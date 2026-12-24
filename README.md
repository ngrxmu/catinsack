# 袋中猫 · CAT IN THE SACK

《袋中猫》（Cat in the Sack）3～5 人拍卖心理博弈联机 Web 桌游，支持 3 人局自动加入「神秘牌手」虚拟牌堆、实时交互式新手引导、智能 AI 补位/断线托管，并原生接入 **OpenPlayYard** 统一代理鉴权账号与纯真人胜率统计系统。

## 功能特性

- **原汁原味 3～5 人规则**：开局随机暗弃 1 张牌，9 轮暗装袋、竞价与递增撤退金币、大小狗吓跑及多狗互咬退场结算，最终以「猫牌净分 + 剩余金币」决胜。
- **实时联机与 AI 补位**：基于 Node.js + Express + `ws` 的权威房间服务端，支持 4 位房间码与邀请链接自动入房、AI 补位、断线重连与 AI 临时托管。
- **OpenPlayYard 统一账号与胜率集成**：启用 `TRUST_PROXY_AUTH=1` 后，自动解析反向代理（Caddy `forward_auth`）注入的 `X-OPY-User-Id`、`X-OPY-Username`、`X-OPY-Nickname`、`X-OPY-Role` 请求头：
  - 将玩家 `clientId` 与 OpenPlayYard 账号 ID 确定性绑定，跨设备/刷新可自动重连回原座位；
  - 服务端强制同步 OpenPlayYard 昵称，前端锁定昵称展示并支持点击真人玩家查看全平台胜率；
  - 仅在纯真人对局（全程无 AI 补位或中途 AI 托管）结算时，非阻塞上报战绩至 OpenPlayYard 内部胜率接口；
  - 支持在 OpenPlayYard 嵌入式窗口中点击返回按钮关闭当前窗口。

## 快速开始

需要 Node.js 18+：

```bash
npm install
npm start
```

默认监听 `http://127.0.0.1:3009`。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 服务端监听地址 |
| `PORT` | `3009` | 服务端监听端口 |
| `TRUST_PROXY_AUTH` | 未开启 | 设为 `1` / `true`（或传入 `--trust-proxy-auth`）时信任反向代理注入的 `X-OPY-*` 账号头 |
| `OPY_INTERNAL_URL` | `http://127.0.0.1:8080/api/internal/match-result` | 纯真人对局结算后的 OpenPlayYard 战绩上报地址 |
| `OPY_DISABLE_REPORT` | 未开启 | 设为 `1` 时禁用 OpenPlayYard 战绩上报 |

## 运行测试

```bash
npm test
```

## OpenPlayYard 服务器部署

仓库在 `deploy/catinsack.service` 提供了配合 OpenPlayYard 与 Caddy `forward_auth` 的 systemd 配置：

```bash
cd /opt/catinsack
npm ci --omit=dev
sudo cp deploy/catinsack.service /etc/systemd/system/catinsack.service
sudo systemctl daemon-reload
sudo systemctl enable --now catinsack
```

在 OpenPlayYard 的 Caddyfile 中将 `/catinsack/*` 通过 `forward_auth 127.0.0.1:8080`（`/api/auth/verify`）剥离前缀后反代至 `127.0.0.1:3009` 即可上线。
