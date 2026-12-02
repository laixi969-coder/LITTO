import { randomUUID } from "node:crypto";
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { fromJsonSchema, McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import type { CallToolResult, ReadResourceResult, Resource } from "@modelcontextprotocol/server";
import { Router } from "express";
import type { Request } from "express";
import type { MessageDescriptor } from "@toonflow/i18n";
import { detectLocale, msg, translate } from "@toonflow/i18n";

export type { ReadResourceResult, Resource } from "@modelcontextprotocol/server";

export type McpTool = {
  name: string;
  aliases?: readonly string[];
  description: string;
  inputSchema: Record<string, unknown>;
  execute(args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
};

type McpAccess = { owner: string; credential: string };

export type McpOptions = {
  getTools(): Promise<McpTool[]>;
  authorize(request: Request): boolean | McpAccess | Promise<boolean | McpAccess>;
  runInRequest?<T>(request: Request, operation: () => T): T;
  translate?(message: string | MessageDescriptor): string;
  translateError?(error: unknown): string;
  resources?: {
    list(signal: AbortSignal): Promise<Resource[]>;
    read(uri: string, signal: AbortSignal): Promise<ReadResourceResult>;
  };
};

function toToolResult(value: unknown): CallToolResult {
  const data = JSON.parse(JSON.stringify(value ?? null));
  if (data && Array.isArray(data.content)) {
    const result = CallToolResultSchema.parse(data);
    return {
      content: result.content,
      structuredContent: result.structuredContent ?? (data.details === undefined ? undefined : { details: data.details }),
      isError: result.isError,
    };
  }
  return {
    content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data) }],
    structuredContent: data && typeof data === "object" && !Array.isArray(data) ? data : { result: data },
  };
}

export function createMcpRouter(options: McpOptions) {
  const translateMessage = options.translate ?? ((message: string | MessageDescriptor) => translate(message, undefined,
    detectLocale([Intl.DateTimeFormat().resolvedOptions().locale])));
  const translateError = options.translateError ?? ((error: unknown) => translateMessage(error instanceof Error ? error.message : String(error)));
  const createServer = () => {
    const resources = options.resources;
    const server = new McpServer({ name: "toonflow", version: "0.0.0" }, {
      capabilities: { tools: { listChanged: false }, ...(resources ? { resources: { subscribe: false, listChanged: false } } : {}) },
      instructions: "先调用 milimiliMcp 获取连接和工作区；从 tools/list 读取当前工具参数。业务工具使用 {target: {connectionId, directory}, args: {...}}。画布与节点必须使用实时工具，禁止直接修改画布 JSON。"
        + (resources ? "通过 resources/list 发现全局技能和附属资料，再以返回的 URI 调用 resources/read 读取最新内容。" : ""),
    });
    if (resources) {
      server.server.setRequestHandler("resources/list", async (_request, context) => ({ resources: await resources.list(context.mcpReq.signal) }));
      server.server.setRequestHandler("resources/read", async (request, context) => {
        try { return await resources.read(request.params.uri, context.mcpReq.signal); }
        catch (error) {
          const failure = error as { status?: number; code?: string } | null;
          const message = translateError(error);
          if (failure?.status === 404 || failure?.code === "ENOENT") throw new ProtocolError(ProtocolErrorCode.ResourceNotFound, message);
          if (failure?.status === 400 || error instanceof URIError) throw new ProtocolError(ProtocolErrorCode.InvalidParams, message);
          throw error;
        }
      });
      server.server.setRequestHandler("resources/templates/list", async () => ({ resourceTemplates: [] }));
    }
    server.server.setRequestHandler("tools/list", async () => ({
      tools: (await options.getTools()).map(tool => ({ name: tool.name, description: tool.description, inputSchema: { ...tool.inputSchema, type: "object" as const } })),
    }));
    server.server.setRequestHandler("tools/call", async (request, context) => {
      const name = request.params.name;
      const tool = (await options.getTools()).find(item => item.name === name || item.aliases?.includes(name));
      if (!tool) throw new ProtocolError(ProtocolErrorCode.InvalidParams, translateMessage(msg`工具不存在或已停用：${request.params.name}`));
      try {
        const parsed = await fromJsonSchema<Record<string, unknown>>(tool.inputSchema)["~standard"].validate(request.params.arguments ?? {});
        if (parsed.issues) throw new Error(parsed.issues.map(issue => issue.message).join("；"));
        return toToolResult(await tool.execute(parsed.value, context.mcpReq.signal));
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: translateError(error) }] };
      }
    });
    return server;
  };
  // ACT: 使用支持取消通知的 Streamable HTTP 会话；单进程宿主不持久化 MCP 会话。
  type Session = { access: true | McpAccess; transport: NodeStreamableHTTPServerTransport; expiry?: ReturnType<typeof setTimeout> };
  const sessions = new Map<string, Session>();
  const idleSessionMs = 60 * 60_000;
  function refreshExpiry(session: Session) {
    if (session.expiry) session.expiry.refresh();
    else session.expiry = setTimeout(() => void session.transport.close().catch(console.error), idleSessionMs).unref();
  }
  const router = Router();
  router.use((request, response) => (options.runInRequest ?? ((_request, operation) => operation()))(request, async () => {
    let opening: NodeStreamableHTTPServerTransport | undefined;
    try {
      const access = await options.authorize(request);
      if (!access) {
        response.setHeader("WWW-Authenticate", 'Bearer realm="MILI MILI"');
        response.status(401).json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: translateMessage("MCP 未开启或访问凭证无效") } });
        return;
      }
      const sessionId = request.get("mcp-session-id");
      const session = sessionId ? sessions.get(sessionId) : undefined;
      const matches = session && session.transport.sessionId === sessionId && (access === true ? session.access === true
        : session.access !== true && session.access.owner === access.owner && session.access.credential === access.credential);
      let transport = matches ? session.transport : undefined;
      if (!sessionId && request.method === "POST") {
        if (access !== true) {
          const stale = [...sessions.values()].filter(item => item.access !== true && item.access.owner === access.owner && item.access.credential !== access.credential);
          if (stale.length) await Promise.all(stale.map(item => item.transport.close()));
        }
        const owned = access === true ? 0 : [...sessions.values()].filter(item => item.access !== true && item.access.owner === access.owner).length;
        if (sessions.size >= 2048 || owned >= 16) {
          response.status(429).json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: translateMessage("MCP 会话过多，请关闭空闲连接后重试") } });
          return;
        }
        // 校验配额与预留名额之间不能 await。SDK 确认握手后才允许使用此 ID。
        const id = randomUUID();
        transport = new NodeStreamableHTTPServerTransport({
          sessionIdGenerator: () => id,
        });
        const next: Session = { access, transport };
        transport.onclose = () => {
          clearTimeout(next.expiry);
          sessions.delete(id);
        };
        sessions.set(id, next);
        refreshExpiry(next);
        opening = transport;
        await createServer().connect(transport);
      }
      if (!transport) {
        response.status(sessionId ? 404 : 400).json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: translateMessage("MCP 会话不存在，请重新连接") } });
        return;
      }
      if (session) refreshExpiry(session);
      await transport.handleRequest(request, response, request.body);
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      console.error(error);
      response.status(500).json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: translateError(error) } });
    } finally {
      if (opening && (!opening.sessionId || response.statusCode >= 400 || response.destroyed && !response.writableFinished))
        await opening.close().catch(console.error);
    }
  }));
  return Object.assign(router, { close: async () => {
    await Promise.all([...sessions.values()].map(({ transport }) => transport.close()));
  } });
}
