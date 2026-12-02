import * as assets from "@/utils/assets";
import * as xingsuan from "@/utils/xingsuan";
import * as desktop from "@/utils/desktop";
import * as providerDebug from "@/utils/media/debug";
import * as mediaJobs from "@/utils/media/jobs";
import * as mediaLipSync from "@/utils/media/lipSync";
import * as mediaVoice from "@/utils/media/voiceDecision";
import * as mediaGeneration from "@/utils/media/generation";
import * as mediaCoverage from "@/utils/media/coverage";
import * as mediaSpend from "@/utils/media/spend";
import * as mediaTimeline from "@/utils/media/timeline";
import * as mediaBlocking from "@/utils/media/blocking";
import * as mediaProvider from "@/utils/media/provider";
import * as transcription from "@/utils/media/transcription";
import * as ffmpeg from "@/utils/ffmpeg";
import * as pluginInstall from "@/utils/plugins/install";
import conf, { removeLegacySettings, settingsRevision } from "@/utils/conf";
import * as ai from "@/utils/ai";
import * as plugins from "@/utils/plugins/tools";
import * as nodePlugins from "@/utils/plugins/nodes";
import * as agent from "@/agent";
import * as canvas from "@/agent/bridge/canvas";
import * as question from "@/agent/bridge/question";
import * as workspace from "@/utils/workspace";
import * as workspaceFile from "@/utils/workspace/files";
import * as skillFile from "@/utils/skills/files";
import * as mcpControl from "@/utils/mcp/control";
import * as mcpAccount from "@/utils/mcp/account";
import * as mcpRuntime from "@/utils/mcp/runtime";
import * as teams from "@/utils/teams";
import * as a2aSettings from "@/agent/a2a/settings";
import * as personalization from "@/utils/personalization";
import * as mentionFiles from "@/agent/mentionFiles";
import * as story from "@/utils/story";
import * as autoFilm from "@/utils/autoFilm";
import * as creative from "@/utils/creative";

export default {
  creative,
  autoFilm,
  story,
  assets,
  xingsuan,
  desktop,
  providerDebug,
  mediaGeneration,
  mediaCoverage,
  mediaSpend,
  mediaTimeline,
  mediaBlocking,
  mediaJobs,
  mediaVoice,
  mediaLipSync,
  mediaProvider,
  transcription,
  ffmpeg,
  pluginInstall,
  conf,
  removeLegacySettings,
  settingsRevision,
  ai,
  plugins,
  nodePlugins,
  agent,
  canvas,
  question,
  workspace,
  workspaceFile,
  skillFile,
  mcpControl,
  mcpAccount,
  mcpRuntime,
  teams,
  a2aSettings,
  personalization,
  mentionFiles,
};
