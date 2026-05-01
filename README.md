# SwebSSH

一个轻量、固定布局、偏原生客户端体验的 Web SSH 工具。
Preview screenshots are omitted from the public README. Add repository-local assets here if needed.

## 获取方式

- GitHub: `https://github.com/btjidi/SwebSSH`
- Docker Hub Frontend: `btjidi/swebssh-frontend:latest`
- Docker Hub Backend: `btjidi/swebssh-backend:latest`

拉取源码：

```bash
git clone https://github.com/btjidi/SwebSSH.git
cd SwebSSH
```

直接拉取镜像：

```bash
docker pull btjidi/swebssh-frontend:latest
docker pull btjidi/swebssh-backend:latest
```

SwebSSH 的定位不是“大而全后台”，而是更接近桌面 SSH 客户端的使用方式：

- 多标签 SSH 会话
- SFTP 文件浏览与上传
- 自动恢复上次会话
- 移动端可用
- Docker 一键部署

## 特性

- 轻量 SSH 工作台
  - 顶部单会话标签栏
  - 固定布局
  - 精简左侧信息与文件区
- SFTP 文件操作
  - 浏览目录
  - 上传文件
  - 新建文件夹
  - 新建文件
- 连接管理
  - 新增服务器
  - 编辑服务器
  - 删除服务器
  - 快速连接已保存服务器
- 自动连接
  - 刷新后恢复上次打开的服务器标签
  - 支持同一服务器多开标签
- 移动端优化
  - 系统键盘弹出时自动调整布局
  - 可选虚拟终端辅助键盘
- Docker 优先
  - 前后端镜像分离
  - 支持 `amd64` / `arm64`

## 技术栈

- Frontend
  - Vue 3
  - Pinia
  - Vue Router
  - Vue I18n
  - xterm.js
  - Element Plus
- Backend
  - Node.js
  - Express
  - ws
  - ssh2
  - sqlite3

## 项目结构

```text
swebssh/
├── docker-compose.yml
├── package.json
├── packages/
│   ├── frontend/
│   │   ├── src/
│   │   └── Dockerfile
│   └── backend/
│       ├── src/
│       ├── data/
│       └── Dockerfile
└── docker-images/
```

## 快速开始

### 方式一：直接使用已发布镜像进行部署
复制以下命令在终端运行
```bash
mkdir ./swebssh
cd ./swebssh

cat > docker-compose.yml << 'EOF'
services:
  frontend:
    image: btjidi/swebssh-frontend:latest
    pull_policy: always
    container_name: swebssh-frontend
    restart: unless-stopped
    ports:
      - "18111:80"
    depends_on:
      - backend
    networks:
      - swebssh-network

  backend:
    image: btjidi/swebssh-backend:latest
    pull_policy: always
    container_name: swebssh-backend
    restart: unless-stopped
    environment:
      NODE_ENV: production
      PORT: 3001
    networks:
      - swebssh-network

networks:
  swebssh-network:
    driver: bridge
    name: swebssh-network
    enable_ipv6: true
    ipam:
      config:
        - subnet: fd01::/80
          gateway: fd01::1
EOF
```



启动：

```bash
docker compose up -d
```


默认访问地址：

- [http://127.0.0.1:18111](http://127.0.0.1:18111)

首次启动时会进入初始化页面，用于创建管理员账号和密码。

### 方式二：本地源码开发

安装依赖：

```bash
npm install
```

启动后端：

```bash
npm run dev:backend
```

启动前端：

```bash
npm run dev:frontend
```

前端默认开发地址通常为：

- [http://127.0.0.1:5173](http://127.0.0.1:5173)

## Docker 运行说明

### 当前 compose 行为

`docker-compose.yml` 可进行本地build部署：

- 前端本地构建：packages/frontend/Dockerfile
- 后端本地构建：packages/backend/Dockerfile

### 数据目录

运行时数据保存在：

- `./data`

包括：

- SQLite 数据库
- Session 数据
- 运行时生成内容

如果你要重置数据，只需要删除 `./data` 下的运行文件即可。

## 手动运行容器

如果你不想用 compose，也可以直接运行：

```bash
docker network create swebssh-network 2>/dev/null || true
docker rm -f swebssh-frontend swebssh-backend 2>/dev/null || true
mkdir -p data

docker run -d \
  --name swebssh-backend \
  --network swebssh-network \
  --network-alias backend \
  -e NODE_ENV=production \
  -e PORT=3001 \
  btjidi/swebssh-backend:latest

docker run -d \
  --name swebssh-frontend \
  --network swebssh-network \
  -p 18111:80 \
  btjidi/swebssh-frontend:latest
```

## 多架构镜像构建

前端：

```bash
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -f packages/frontend/Dockerfile \
  -t btjidi/swebssh-frontend:latest \
  --push .
```

后端：

```bash
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -f packages/backend/Dockerfile \
  -t btjidi/swebssh-backend:latest \
  --push .
```

推送后可检查 manifest：

```bash
docker buildx imagetools inspect btjidi/swebssh-frontend:latest
docker buildx imagetools inspect btjidi/swebssh-backend:latest
```

## 常用命令

查看容器状态：

```bash
docker compose ps
```

查看日志：

```bash
docker compose logs -f backend
docker compose logs -f frontend
```

停止：

```bash
docker compose down
```

更新并重建（服务器推荐）：

```bash
cd /root/SwebSSH
git pull
docker compose down
docker compose up -d --build
docker compose ps
```

删除 Docker 相关资源并重新构建（保留 `./data`）：

```bash
cd /root/SwebSSH
docker rm -f swebssh-frontend-v2 swebssh-backend-v2
docker compose down --remove-orphans
docker compose up -d --build
docker compose ps
```

如果你还要连运行数据一起清空（会重置账号和业务数据）：

```bash
cd /root/SwebSSH
docker compose down --remove-orphans
rm -rf ./data/*
docker compose up -d --build --force-recreate
docker compose ps
```

如果你现在使用的是“数据存放在容器内”的部署方式，重置数据应删除并重建容器，而不是只删除 `./data`：

```bash
cd /root/SwebSSH
docker compose down --remove-orphans
docker compose up -d --build --force-recreate
docker compose ps
```

仅更新并重启单个服务：

```bash
cd /root/SwebSSH
docker compose up -d --build frontend
docker compose up -d --build backend
```

## 当前产品方向

当前项目基于 https://github.com/Heavrnl/nexus-terminal 进行开发

SwebSSH 已经收缩成更纯的 SSH 客户端，重点保留：

- SSH
- SFTP
- 基础连接管理
- 多标签会话
- 移动端使用体验

删除了大量平台化功能，例如：

- 仪表盘
- 通知管理
- 审计日志
- 代理管理
- Docker 管理
- RDP / VNC
- Passkey / TOTP / CAPTCHA

## License

MIT
