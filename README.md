# zhilian-box（智连工具箱）

智连出品的多功能工具箱：一个插件，多个功能，各自独立开关。

## 功能与默认状态

| 模块 | 功能 | 默认 |
|---|---|---|
| 重启 | 标题栏「应用 / 编辑」同级重启按钮：两段确认、会话/安装感知、计划任务重启 | **开** |
| `/clear` 命令 | 清空当前会话模型上下文，保留系统提示词、工具与 MCP | 关，设置页开启 |
| 智连 MCP | 聊天输入框直接生图/生视频（OAuth 授权，不接触 API Key，费用走站内余额） | 关，设置页授权后开启 |
| 常规模式预设 | 工具箱自带「常规模式（智连工具箱）」agent 预设（关卡式交付流程） | 关，启用后重启 DSH 生效 |
| 全权模式预设 | 工具箱自带「全权模式（智连工具箱）」agent 预设（权限全放开、不设确认门槛） | 关，启用后重启 DSH 生效 |

设计原则：**重启是低风险的便利功能，默认开；其余模块都涉及你的会话或账户，必须用户在设置页主动开启才生效**。

启用/停用 MCP 或模式预设这类需要重启才生效的操作，会弹窗询问「立即重启 / 稍后重启」；有会话正在生成时，「立即重启」的弹窗里会提示中断影响。

## 重启

行为与原 dsh-restart-center 一致（本插件是它的改名与扩展）：

- 位置：`shell.overlay` 贴在 `[data-windows-menu]` 右侧，非 Windows / 浏览器模式自动不渲染；
- 状态药丸：插件安装中 / 排队中 / 会话运行中，每 5 秒刷新；
- 两段确认：第一段说清现状（绿/黄/红三色），第二段最后确认；焦点默认在取消键，Esc 关闭；
- 执行：Windows 计划任务启动新实例（唯一能活过进程树死亡的自启路径），杀进程只按安装根目录匹配，不误伤别家应用。

## `/clear`

与官方 `/compact` 同机制：`compaction/prune` 影子价格 + `user/message` 检查点（`surfaceOp: replace`）遮蔽系统提示词之后的全部节点。系统提示词、工具定义、MCP 服务保留；不删会话、不删日志；忙时拒绝；旧版本脏投影会被下一次清空自愈。

## 智连 MCP（可选）

把 `si.zlink.win`（备用 `si.888425.xyz`）的远程 MCP（OAuth 2.1）桥成 stdio 供 DSH 内置 `dsh-mcp-client` 使用。工具形如 `mcp__zhilian__generate_image` / `generate_video`。

设置页提供：

1. **登录授权**：一键拉起浏览器完成站点账号授权（PKCE，令牌只写本机文件）；
2. **启用/停用**：把 `mcp-zhilian` 桥写进 / 移出 profile 的 `cordis.patch.yml`，重启后生效；
3. **令牌状态与刷新**：显示令牌到期时间，手动续期。

未启用时插件不加载任何 MCP 相关代码，桥进程不存在。

## 侧栏面板

DSH 支持侧栏面板的版本（sidebar.panellist / main 插槽）会在左侧栏「插件市场」上方增加一行「智连工具箱」，点击在主列打开完整界面；设置页分区照旧保留，两处操作状态同步。没有这些插槽的宿主自动回落到设置页入口。

## 自升级

插件每天检查一次本站的版本清单，发现新版本时，侧栏入口名称后面会出现「· 新版本」，面板标题旁显示红色「新版本 vX.Y.Z」标记。点标记会弹窗询问「立即更新 / 稍后」。更新由 DSH 自带的插件管理器完成（先移除旧版本再安装新版本，安装失败会恢复旧版本），完成后需要重启 DSH 才生效。

- 从插件市场或 GitHub 安装的插件支持自升级。
- 从本地目录（`link:`）安装的插件无法自升级，会提示到「设置 → 插件」手动更新。
- 检查地址：`https://si.zlink.win/dsh/versions.json`（备用 `https://si.888425.xyz`）。

## 安装（本地插件）

1. 仓库放 `~/.dsh/local-plugins/dsh-zhilian-box`；
2. `~/.dsh/profiles/<profile>/node_modules/` 建 junction：
   `mklink /J "%USERPROFILE%\.dsh\profiles\<profile>\node_modules\dsh-zhilian-box" "%USERPROFILE%\.dsh\local-plugins\dsh-zhilian-box"`
3. `cordis.patch.yml` 加 `- insert: [- id: zhilian-box, name: dsh-zhilian-box]`；
4. profile `package.json` 的 `dependencies` 登记 `"dsh-zhilian-box": "link:C:/Users/<用户名>/.dsh/local-plugins/dsh-zhilian-box"`（市场「已安装」列表读这里）。

## 回滚

- 整体：从 `cordis.patch.yml` 删 `zhilian-box` 行，重启 DSH；
- 单模块：设置页关闭对应开关；
- MCP 彻底清理：再删 `~/.dsh/local-mcp/zhilian-mcp/`（含令牌）。

## 测试

```sh
node dsh-zhilian-box/_harness.mjs        # Host 侧：路由、状态判定、/clear
node dsh-zhilian-box/_client-check.mjs   # Client 侧：渲染路径与文案
```

## 常规模式预设（可选）

把本机 `@local/dsh-gated-coding-preset`（常规模式）收进工具箱：`presets/regular.cordis.yml` 是完整预设定义（id `preset-zhilian-regular`、mode id `zhilian-regular`、名称「常规模式（智连工具箱）」）。

- 设置页「启用」= 往 profile `cordis.patch.yml` 写托管块（标记 `# zhilian-box preset managed`），重启 DSH 后在模式选择器出现；
- 与本机已有的 gated-coding 预设 id 不同，可共存；不需要时设置页「停用」即整块切除。


## 推荐插件（设置页底部）

用量计费（完整版仪表盘）与自动续跑由上游作者维护，本插件不再内嵌，改为在设置页底部推荐：

- 已安装的直接显示版本号；未安装的给出两条路：
  - **有 dsh-market**：复制搜索词（包名），到插件市场「发现」粘贴搜索安装；
  - **没有市场**：复制一段安装提示词，粘贴到任意会话框发送，让当前智能体会话执行 `dsh plugin add <包名>` 并重启 DSH。
- 判定依据是当前 profile `package.json` 的依赖表；市场是否存在看是否装有 `dshmarket`。
