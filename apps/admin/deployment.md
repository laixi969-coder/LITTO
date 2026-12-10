# 独立管理后台

后台使用独立域名和现有业务服务。开发时启动原服务，然后执行 `bun run dev:admin`，打开 <http://127.0.0.1:5189>。开发代理默认连接本机 3000 端口，可通过 `ADMIN_API_ORIGIN` 指定业务服务地址。

## 发布与回滚

仓库根目录执行以下命令。站点目录由静态服务器读取，首次发布使用专属空目录。每次发布使用唯一版本号，例如完整 Git 提交号。

```sh
bun run build:admin
bun run release:admin publish /srv/milimili/admin "$releaseId"
bun run release:admin rollback /srv/milimili/admin "$previousReleaseId"
```

GitHub Actions 的 **Build admin release** 也可手动为所选分支生成产物。下载并解压后，部署机只需要 Bun 和这份产物。在解压目录执行以下命令。

```sh
bun adminTools/release.js publish /srv/milimili/admin "$releaseId" ./admin
bun adminTools/release.js rollback /srv/milimili/admin "$previousReleaseId"
```

发布时先将整份构建写入 `releases/<版本>/`，再原子替换根目录的 `index.html`。回滚直接切回指定版本。保留旧目录可以让已打开的页面继续加载同版本的图表和设置面板。站点入口应禁止缓存，版本目录内的静态资源可以长期缓存。

## 域名和业务 API

以下片段放入管理域名自己的 HTTPS Nginx `server`，将示例上游替换为当前业务服务。后台使用该域名自己的登录 Cookie，通过同源代理调用 `/cloud/` 和 `/api/`。保留公开的 Host 和浏览器 Origin，沿用服务端对管理员、超级管理员及本机操作的权限判断。TLS 代理后，将后台的完整 HTTPS 来源加入服务端已有的 `MILIMILI_CORS_ORIGINS` 列表。

```nginx
root /srv/milimili/admin;
index index.html;

location = /index.html {
    add_header Cache-Control "no-store" always;
}
location /releases/ {
    try_files $uri =404;
    add_header Cache-Control "public, max-age=31536000, immutable";
}
location ~ ^/(cloud|api)/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Toonflow-Local-Client 0;
}
location / {
    try_files $uri =404;
}
```

后台复用现有账号、权限、模型配置、运营统计和数据目录。修改共享 API 时，先发布兼容现有客户端的服务端版本，再切换后台入口。
