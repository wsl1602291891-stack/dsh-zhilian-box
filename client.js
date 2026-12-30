window.__ModuleLoader__.load({
  id: 'dsh-zhilian-box',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const API = '/dsh-zhilian-box/api'
    const STATUS = `${API}/status`
    const RESTART = `${API}/restart`
    const SETTINGS = `${API}/settings`
    const MODULES = `${API}/settings/modules`
    const MCP_STATE = `${API}/mcp/state`
    const MCP_LOGIN = `${API}/mcp/login`
    const MCP_REFRESH = `${API}/mcp/refresh`
    const MCP_ENABLE = `${API}/mcp/enable`
    const MCP_DISABLE = `${API}/mcp/disable`
    const RECS_STATE = `${API}/recommendations`
    const PRESET_STATE = `${API}/preset/state`
    const PRESET_ENABLE = `${API}/preset/enable`
    const PRESET_DISABLE = `${API}/preset/disable`
    const GAP = 2

    /** Copy for both shipped locales. */
    const COPY = {
      zh: {
        label: '重启',
        busy: '重启中…',
        title: '重启应用与 Host（装完插件用它代替关掉再打开）',
        // 第一段：现状
        step1Title: '确认重启应用？',
        idle: '当前没有会话在运行，可以安心重启。',
        idleNote: '应用和 Host 会关闭后重新启动，已保存的会话不受影响。',
        running: (n, ids) =>
          `有 ${n} 个会话正在运行（${ids}），重启会中断正在生成的回复。`,
        runningNote: '其它已保存的会话不受影响；被中断的这一轮需要重新发送。',
        installActive: (detail) =>
          `插件正在安装中${detail}。现在重启会打断安装，并可能留下装了一半的依赖。`,
        installQueued: '有插件安装任务正在排队或准备中，现在重启会取消它。',
        installHint: '建议等安装结束（按钮旁的提示消失）再重启。',
        unknown: '没能读到当前运行状态，重启前请自行确认没有在跑的任务。',
        cancel: '取消',
        cont: '继续',
        // 第二段：最后确认
        step2Title: '最后确认：立即重启？',
        step2Body: '点「立即重启」后窗口会关闭，约 10 秒后自动重新打开；端口、模型与插件设置都会保留。',
        step2Warn: '被中断的生成不会自动续上。',
        back: '返回',
        confirm: '立即重启',
        failed: (message) => `重启失败：${message}`,
        unreachable: '连不上重启接口，请确认应用仍在运行',
        // 状态提示
        badgeInstalling: '插件安装中',
        badgeQueued: '安装排队中',
        badgeRunning: (n) => `${n} 个会话运行中`,
        badgeHintInstalling: '插件正在安装，装完再重启',
        badgeHintQueued: '有安装任务在排队，装完再重启',
        badgeHintRunning: '有会话正在生成，重启会中断',
      },
      en: {
        label: 'Restart',
        busy: 'Restarting…',
        title: 'Restart the app and Host (use this instead of closing and reopening after installing a plugin)',
        step1Title: 'Restart the app?',
        idle: 'No session is running, so it is safe to restart.',
        idleNote: 'The app and its Host close and start again; saved sessions are unaffected.',
        running: (n, ids) => `${n} session(s) are running (${ids}); restarting interrupts their replies.`,
        runningNote: 'Other saved sessions are unaffected; an interrupted turn has to be sent again.',
        installActive: (detail) =>
          `A plugin is installing${detail}. Restarting now interrupts it and can leave half-installed dependencies.`,
        installQueued: 'A plugin install is queued or preparing; restarting now cancels it.',
        installHint: 'Wait until the badge next to the button disappears.',
        unknown: 'The running state could not be read; confirm nothing is in flight before restarting.',
        cancel: 'Cancel',
        cont: 'Continue',
        step2Title: 'Final check: restart now?',
        step2Body: 'The window closes and reopens automatically in about 10 seconds; ports, models and plugin settings are kept.',
        step2Warn: 'An interrupted generation is not resumed automatically.',
        back: 'Back',
        confirm: 'Restart now',
        failed: (message) => `Restart failed: ${message}`,
        unreachable: 'Cannot reach the restart endpoint; check that the app is still running',
        badgeInstalling: 'Installing plugin',
        badgeQueued: 'Install queued',
        badgeRunning: (n) => `${n} running`,
        badgeHintInstalling: 'A plugin is installing; restart after it finishes',
        badgeHintQueued: 'An install is queued; restart after it finishes',
        badgeHintRunning: 'A session is generating; restarting interrupts it',
      },
    }

    /**
     * The Desktop shell mounts its Application/Edit menubar as a fixed shadow
     * host with no plugin slot, so the control is placed from that row's live
     * box and re-measured whenever it can move. In a browser, and on builds
     * without the caption menubar, the control stays hidden.
     */
    function findMenuHost() {
      return document.querySelector('[data-windows-menu]')
    }

    function measureLeft() {
      const host = findMenuHost()
      if (host === null) return null
      const rect = host.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return null
      return Math.round(rect.right + GAP)
    }

    /** Read the Host's live picture; a failure reads as unknown, never as idle. */
    async function readStatus() {
      try {
        const response = await fetch(STATUS, { cache: 'no-store' })
        if (!response.ok) return { ok: false }
        const body = await response.json()
        return {
          ok: body.ok === true,
          running: Number(body.running) || 0,
          runningSessions: Array.isArray(body.runningSessions) ? body.runningSessions : [],
          install: {
            active: body.install?.active === true,
            queued: body.install?.queued === true,
            registry: typeof body.install?.registry === 'string' ? body.install.registry : null,
            attempt: body.install?.attempt ?? null,
          },
        }
      } catch {
        return { ok: false }
      }
    }

    /**
     * Human detail for an install attempt, e.g. "（第 2/2 个源 · registry.npmmirror.com）".
     * The Host reports the registry on the install itself and the position in
     * `attempt`; the trailing slash a registry URL carries is noise here.
     */
    function attemptDetail(copy, install) {
      const total = Number(install?.attempt?.total) || 0
      const registry = String(install?.registry ?? '')
        .replace(/^https?:\/\//u, '')
        .replace(/\/+$/u, '')
      const name = registry === '' ? '' : ` · ${registry}`
      if (total === 0) return registry === '' ? '' : copy === COPY.zh ? `（源：${registry}）` : ` (source ${registry})`
      const index = Number(install.attempt.index) || 1
      return copy === COPY.zh
        ? `（第 ${index}/${total} 个源${name}）`
        : ` (source ${index}/${total}${name})`
    }

    function RestartCenter({ ctx }) {
      // Start in the active locale, so the first paint is never the wrong language.
      const [copy, setCopy] = React.useState(() =>
        ctx.locale.getSnapshot().active === 'en' ? COPY.en : COPY.zh,
      )
      const [left, setLeft] = React.useState(null)
      const [phase, setPhase] = React.useState('idle')
      const [status, setStatus] = React.useState({ ok: false })
      const [step, setStep] = React.useState(0)
      const [error, setError] = React.useState('')
      const cancelRef = React.useRef(null)

      React.useEffect(() => {
        const read = () => {
          const snapshot = ctx.locale.getSnapshot()
          setCopy(snapshot.active === 'en' ? COPY.en : COPY.zh)
        }
        read()
        return ctx.locale.subscribe(read)
      }, [])

      // Follow the menubar's live position: window resize, sidebar collapse and
      // shell re-renders can all move it.
      React.useEffect(() => {
        let frame = 0
        const sync = () => {
          if (frame !== 0) return
          frame = requestAnimationFrame(() => {
            frame = 0
            setLeft((current) => {
              const next = measureLeft()
              return next === current ? current : next
            })
          })
        }
        sync()
        window.addEventListener('resize', sync)
        const timer = window.setInterval(sync, 1000)
        const observer = new MutationObserver(sync)
        observer.observe(document.body, { childList: true, subtree: true })
        return () => {
          if (frame !== 0) cancelAnimationFrame(frame)
          window.clearInterval(timer)
          window.removeEventListener('resize', sync)
          observer.disconnect()
        }
      }, [])

      // Keep the ambient badge (install / running) current while the page lives.
      React.useEffect(() => {
        let cancelled = false
        const poll = async () => {
          const next = await readStatus()
          if (!cancelled) setStatus(next)
        }
        poll()
        const timer = window.setInterval(poll, 5000)
        return () => {
          cancelled = true
          window.clearInterval(timer)
        }
      }, [])

      // Focus lands on the safe button, so a stray Enter cannot restart the app.
      React.useEffect(() => {
        if (step === 0) return
        cancelRef.current?.focus()
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          setStep(0)
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
      }, [step])

      if (left === null) return null

      const busy = phase === 'busy'
      const install = status.install ?? { active: false, queued: false }
      const running = Number(status.running) || 0

      const open = async () => {
        if (busy) return
        setError('')
        const next = await readStatus()
        setStatus(next)
        setStep(1)
      }

      const close = () => {
        setStep(0)
      }

      const confirm = async () => {
        setStep(0)
        setPhase('busy')
        try {
          const response = await fetch(RESTART, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            // The user has now passed both dialogs; the Host still refuses an
            // unconfirmed call, so this flag is what unlocks it.
            body: JSON.stringify({ force: true }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.restarting !== true) {
            throw new Error(body.error ?? `HTTP ${response.status}`)
          }
          // The launcher kills this page shortly; stay busy so a second click
          // cannot stack another restart.
        } catch (cause) {
          setError(copy.failed(String(cause?.message ?? cause)))
          setPhase('idle')
        }
      }

      // 中文用顿号，英文用逗号 + 空格。
      const ids = (status.runningSessions ?? []).join(copy === COPY.zh ? '、' : ', ')

      const badge = install.active
        ? { text: copy.badgeInstalling, hint: copy.badgeHintInstalling, tone: 'installing' }
        : install.queued
          ? { text: copy.badgeQueued, hint: copy.badgeHintQueued, tone: 'queued' }
          : running > 0
            ? { text: copy.badgeRunning(running), hint: copy.badgeHintRunning, tone: 'running' }
            : null

      const button = h(
        'button',
        {
          type: 'button',
          className: 'dsh-rc-button',
          title: error === '' ? copy.title : error,
          'aria-label': copy.title,
          'aria-busy': busy ? 'true' : 'false',
          disabled: busy,
          onClick: open,
        },
        busy ? copy.busy : copy.label,
      )

      const pill =
        badge === null
          ? null
          : h(
              'span',
              {
                className: `dsh-rc-pill is-${badge.tone}`,
                title: badge.hint,
              },
              h('span', { className: 'dsh-rc-dot', 'aria-hidden': 'true' }),
              badge.text,
            )

      const line = (text, tone) =>
        h('p', { className: tone === undefined ? 'dsh-rc-body' : `dsh-rc-body is-${tone}` }, text)

      const dialogOne =
        step !== 1
          ? null
          : h(
              'div',
              {
                className: 'dsh-rc-scrim',
                onPointerDown: (event) => {
                  if (event.target === event.currentTarget) close()
                },
              },
              h(
                'div',
                {
                  className: 'dsh-rc-dialog',
                  role: 'dialog',
                  'aria-modal': 'true',
                  'aria-labelledby': 'dsh-rc-title-1',
                },
                h('h2', { id: 'dsh-rc-title-1', className: 'dsh-rc-title' }, copy.step1Title),
                status.ok === false
                  ? line(copy.unknown, 'warn')
                  : running > 0
                    ? line(copy.running(running, ids), 'warn')
                    : line(copy.idle, 'calm'),
                status.ok === false ? null : line(running > 0 ? copy.runningNote : copy.idleNote),
                install.active
                  ? line(copy.installActive(attemptDetail(copy, install)), 'danger')
                  : install.queued
                    ? line(copy.installQueued, 'danger')
                    : null,
                install.active || install.queued ? line(copy.installHint, 'muted') : null,
                h(
                  'div',
                  { className: 'dsh-rc-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-rc-action',
                      ref: cancelRef,
                      onClick: close,
                    },
                    copy.cancel,
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-rc-action is-primary',
                      onClick: () => setStep(2),
                    },
                    copy.cont,
                  ),
                ),
              ),
            )

      const dialogTwo =
        step !== 2
          ? null
          : h(
              'div',
              {
                className: 'dsh-rc-scrim',
                onPointerDown: (event) => {
                  if (event.target === event.currentTarget) close()
                },
              },
              h(
                'div',
                {
                  className: 'dsh-rc-dialog',
                  role: 'dialog',
                  'aria-modal': 'true',
                  'aria-labelledby': 'dsh-rc-title-2',
                },
                h('h2', { id: 'dsh-rc-title-2', className: 'dsh-rc-title' }, copy.step2Title),
                line(copy.step2Body),
                running > 0 ? line(copy.step2Warn, 'warn') : null,
                install.active || install.queued ? line(copy.installHint, 'muted') : null,
                h(
                  'div',
                  { className: 'dsh-rc-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-rc-action',
                      ref: cancelRef,
                      onClick: close,
                    },
                    copy.back,
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-rc-action is-danger',
                      onClick: confirm,
                    },
                    copy.confirm,
                  ),
                ),
              ),
            )

      return h(
        React.Fragment,
        null,
        h(
          'div',
          {
            style: {
              position: 'fixed',
              top: 0,
              left: `${left}px`,
              // The overlay layer is a stacking context at 20; the Desktop
              // menubar sits at 1100 and the control is placed past its right
              // edge, so 1100 keeps it level with the chrome row.
              zIndex: 1100,
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              height: 'var(--dsh-windows-titlebar-height, 40px)',
              WebkitAppRegion: 'no-drag',
            },
          },
          button,
          pill,
        ),
        step === 0
          ? null
          : h(
              'div',
              {
                style: {
                  position: 'fixed',
                  inset: 0,
                  zIndex: 1200,
                  WebkitAppRegion: 'no-drag',
                },
              },
              dialogOne,
              dialogTwo,
            ),
        h('style', null, `
          .dsh-rc-button {
            height: 28px;
            padding: 0 10px;
            border: 0;
            border-radius: 6px;
            background: transparent;
            color: var(--dsw-alias-label-secondary);
            font: inherit;
            font-size: 13px;
            line-height: 1;
            cursor: default;
            white-space: nowrap;
            transition: background-color 120ms ease, color 120ms ease;
          }
          .dsh-rc-button:hover:not(:disabled),
          .dsh-rc-button:focus-visible {
            background: var(--dsw-alias-bg-layer-2);
            color: var(--dsw-alias-label-primary);
          }
          .dsh-rc-button:focus-visible {
            outline: 2px solid var(--dsw-alias-brand-primary);
            outline-offset: -2px;
          }
          .dsh-rc-button:disabled { opacity: 0.6; }

          .dsh-rc-pill {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            height: 22px;
            padding: 0 9px;
            border-radius: 999px;
            border: 0.5px solid var(--dsw-alias-border-l2);
            background: var(--dsw-alias-bg-layer-2);
            color: var(--dsw-alias-label-secondary);
            font-size: 12px;
            line-height: 1;
            white-space: nowrap;
            cursor: default;
          }
          .dsh-rc-dot {
            width: 6px;
            height: 6px;
            border-radius: 50%;
            background: currentColor;
            opacity: 0.9;
          }
          .dsh-rc-pill.is-installing { color: var(--dsw-alias-brand-primary); }
          .dsh-rc-pill.is-installing .dsh-rc-dot { animation: dsh-rc-pulse 1.1s ease-in-out infinite; }
          .dsh-rc-pill.is-queued { color: var(--dsw-alias-state-warn-primary); }
          .dsh-rc-pill.is-running { color: var(--dsw-alias-state-warn-primary); }
          @keyframes dsh-rc-pulse {
            0%, 100% { opacity: 0.35; transform: scale(0.85); }
            50% { opacity: 1; transform: scale(1.15); }
          }

          .dsh-rc-scrim {
            position: fixed;
            inset: 0;
            display: flex;
            align-items: center;
            justify-content: center;
            background: rgba(0, 0, 0, 0.42);
          }
          .dsh-rc-dialog {
            width: min(440px, calc(100vw - 48px));
            box-sizing: border-box;
            padding: 20px;
            border-radius: 14px;
            border: 0.5px solid var(--dsw-alias-border-l1);
            background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
            box-shadow: 0 18px 48px rgba(0, 0, 0, 0.42);
            color: var(--dsw-alias-label-primary);
          }
          .dsh-rc-title {
            margin: 0 0 10px;
            font-size: 16px;
            font-weight: 650;
            line-height: 24px;
          }
          .dsh-rc-body {
            margin: 0 0 8px;
            font-size: 14px;
            line-height: 22px;
            color: var(--dsw-alias-label-secondary);
            overflow-wrap: break-word;
          }
          .dsh-rc-body:last-of-type { margin-bottom: 0; }
          .dsh-rc-body.is-calm { color: var(--dsw-alias-state-success-primary); }
          .dsh-rc-body.is-warn { color: var(--dsw-alias-state-warn-primary); }
          .dsh-rc-body.is-danger { color: var(--dsw-alias-state-error-primary); }
          .dsh-rc-body.is-muted {
            font-size: 13px;
            line-height: 20px;
            color: var(--dsw-alias-label-secondary);
            opacity: 0.85;
          }
          .dsh-rc-actions {
            display: flex;
            justify-content: flex-end;
            gap: 8px;
            margin-top: 18px;
          }
          .dsh-rc-action {
            height: 32px;
            padding: 0 14px;
            border-radius: 8px;
            border: 0.5px solid var(--dsw-alias-border-l2);
            background: transparent;
            color: var(--dsw-alias-label-primary);
            font: inherit;
            font-size: 13px;
            cursor: default;
            transition: background-color 120ms ease;
          }
          .dsh-rc-action:hover { background: var(--dsw-alias-bg-layer-2); }
          .dsh-rc-action:focus-visible {
            outline: 2px solid var(--dsw-alias-brand-primary);
            outline-offset: 2px;
          }
          .dsh-rc-action.is-primary {
            border-color: transparent;
            background: var(--dsw-alias-brand-primary);
            color: #fff;
          }
          .dsh-rc-action.is-primary:hover { filter: brightness(1.08); }
          .dsh-rc-action.is-danger {
            border-color: transparent;
            background: var(--dsw-alias-state-error-primary);
            color: #fff;
          }
          .dsh-rc-action.is-danger:hover { filter: brightness(1.08); }
          @media (prefers-reduced-motion: reduce) {
            .dsh-rc-button, .dsh-rc-action { transition: none; }
            .dsh-rc-pill.is-installing .dsh-rc-dot { animation: none; }
          }
        `),
      )
    }

    // ── 智连工具箱设置页 ──────────────────────────────────────────────────────
    // 复用 RestartCenter 的 locale 机制；模块开关读写 host 的 toolbox API。
    const BOX_COPY = {
      zh: {
        title: '智连工具箱',
        intro: '一个插件，多个功能，各自独立开关。重启默认开启，其余功能需要你主动开启。',
        restart: {
          title: '重启按钮',
          desc: '标题栏「应用 / 编辑」同级：两段确认、会话与安装感知。',
          on: '已开启',
          off: '已关闭'
        },
        clear: {
          title: '/clear 清空上下文',
          desc: '输入框敲 /clear：清空当前会话的模型上下文，保留系统提示词、工具与 MCP；不删会话。',
          on: '已开启',
          off: '未开启',
          enable: '开启',
          disable: '关闭'
        },
        mcp: {
          title: '智连 MCP（生图 / 生视频）',
          desc: '聊天输入框直接生图、生视频：走站内账号授权，不接触 API Key，费用按站内余额计。开启需重启 DSH 生效。',
          authorized: '已授权',
          unauthorized: '未授权',
          login: '登录授权',
          refresh: '续期令牌',
          enable: '启用',
          disable: '停用（需重启）',
          restartNeeded: '已写入配置，重启 DSH 后生效',
          expires: (t) => `令牌有效期至 ${t}`,
          bridgeMissing: '桥脚本缺失，请重装本插件',
        },
        preset: {
          title: '常规模式（智连工具箱）',
          desc: '工具箱自带的「常规模式」agent 预设：关卡式开发流程。启用写入配置，重启 DSH 后在模式选择器出现。',
          on: '已启用',
          off: '未启用',
          enable: '启用',
          disable: '停用',
          restartNeeded: '已写入配置，重启 DSH 后生效'
        },
        presetFull: {
          title: '全权模式（智连工具箱）',
          desc: '工具箱自带的「全权模式」agent 预设：沙箱与审批全放开、不设确认门槛。启用写入配置，重启 DSH 后在模式选择器出现。',
          on: '已启用',
          off: '未启用',
          enable: '启用',
          disable: '停用',
          restartNeeded: '已写入配置，重启 DSH 后生效'
        },
        recs: {
          title: '推荐插件',
          intro: '这两项更完整的功能由上游作者维护，建议从插件市场安装；没有市场时复制下面的安装提示词，粘贴到会话框发送即可。',
          installed: '已安装',
          notInstalled: '未安装',
          copySearch: '复制搜索词',
          copyPrompt: '复制安装提示词',
          copiedMarket: '已复制搜索词：打开插件市场「发现」粘贴即可。',
          copiedPrompt: '已复制安装提示词：粘贴到任意会话框发送即可。'
        },
        busy: '处理中…',
        failed: (m) => `操作失败：${m}`,
        restartPrompt: {
          title: '重启 DSH 以加载刚才的更改',
          body: '这项设置已写入配置，需要重启 DSH 才会生效。现在重启，还是稍后再重启？',
          unknown: '没能读到当前运行状态，重启前请自行确认没有在生成中的回复。',
          running: (n) => `有 ${n} 个会话正在生成，现在重启会中断它们，需要重新发送。`,
          now: '立即重启',
          later: '稍后重启',
          restarting: '重启中…',
          failed: (m) => `重启失败：${m}`
        }
      },
      en: {
        title: 'Zhilian Toolbox',
        intro: 'One plugin, independent modules. Restart ships on; the rest need your opt-in.',
        restart: { title: 'Restart button', desc: 'Beside Application/Edit: two-step confirm, session and install awareness.', on: 'On', off: 'Off' },
        clear: { title: '/clear context', desc: 'Type /clear: wipe the model context of the current session, keep the system prompt, tools and MCP.', on: 'On', off: 'Off', enable: 'Enable', disable: 'Disable' },
        mcp: {
          title: 'Zhilian MCP (image / video)',
          desc: 'Generate images and video right from the chat box: site-account authorization, no API keys, billed to your site balance. Enabling needs a DSH restart.',
          authorized: 'Authorized', unauthorized: 'Not authorized',
          login: 'Sign in', refresh: 'Refresh token',
          enable: 'Enable', disable: 'Disable (restart required)',
          restartNeeded: 'Written; restart DSH to apply',
          expires: (t) => `Token valid until ${t}`,
          bridgeMissing: 'Bridge script missing; reinstall this plugin',
        },
        preset: {
          title: 'Regular Mode (Zhilian Toolbox)',
          desc: 'The toolbox ships the gated "regular mode" agent preset: a checkpointed delivery workflow. Enabling writes the profile config; the preset appears in the mode picker after a DSH restart.',
          on: 'Enabled',
          off: 'Disabled',
          enable: 'Enable',
          disable: 'Disable',
          restartNeeded: 'Written; restart DSH to apply'
        },
        presetFull: {
          title: 'Full-access Mode (Zhilian Toolbox)',
          desc: 'The toolbox ships the "full-access mode" agent preset: sandbox and approvals wide open, no confirmation gates. Enabling writes the profile config; the preset appears in the mode picker after a DSH restart.',
          on: 'Enabled',
          off: 'Disabled',
          enable: 'Enable',
          disable: 'Disable',
          restartNeeded: 'Written; restart DSH to apply'
        },
        recs: {
          title: 'Recommended plugins',
          intro: 'These two fuller-featured plugins are maintained upstream. Install from the plugin market when available; otherwise copy the install prompt below and send it in any conversation.',
          installed: 'Installed',
          notInstalled: 'Not installed',
          copySearch: 'Copy search term',
          copyPrompt: 'Copy install prompt',
          copiedMarket: 'Search term copied: paste it in the market Discover tab.',
          copiedPrompt: 'Install prompt copied: paste it into any conversation.'
        },
        busy: 'Working…',
        failed: (m) => `Failed: ${m}`,
        restartPrompt: {
          title: 'Restart DSH to load the change',
          body: 'This setting is written to the profile and takes effect after a DSH restart. Restart now, or later?',
          unknown: 'The running state could not be read; confirm nothing is generating before restarting.',
          running: (n) => `${n} session(s) are generating; restarting now interrupts them and they must be resent.`,
          now: 'Restart now',
          later: 'Later',
          restarting: 'Restarting…',
          failed: (m) => `Restart failed: ${m}`
        }
      }
    }

    async function boxGet(url) {
      const response = await fetch(url, { cache: 'no-store' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.json()
    }
    async function boxPost(url, body) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {})
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || data.ok === false) throw new Error(data.error ?? `HTTP ${response.status}`)
      return data
    }

    function fmtTime(epochMs) {
      if (!Number(epochMs)) return ''
      const d = new Date(epochMs < 1e12 ? epochMs * 1000 : epochMs)
      const pad = (n) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    /**
     * 一个需要重启才生效的动作完成后，弹出「立即重启 / 稍后重启」。
     * 设置页与侧栏主面板共用（两个渲染面各挂一份，弹窗挂在自己的页面里）。
     */
    function useRestartAsk() {
      const [ask, setAsk] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const open = async () => {
        let running = 0
        let ok = true
        try {
          const st = await readStatus()
          ok = st.ok === true
          running = Number(st.running) || 0
        } catch { /* unknown: dialog shows the caution line */ }
        setAsk({ running, ok })
      }
      const close = () => setAsk(null)
      const confirm = async () => {
        setBusy(true)
        try {
          const response = await fetch(RESTART, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ force: true })
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.restarting !== true) throw new Error(body.error ?? `HTTP ${response.status}`)
        } catch (e) {
          setBusy(false)
          setAsk({ ...ask, error: String(e?.message ?? e) })
        }
      }
      return { ask, busy, open, close, confirm }
    }

    /** 重启确认弹窗（挂在触发它的页面里，fixed 遮罩）。 */
    function RestartAskDialog({ copy, state }) {
      if (state.ask === null) return null
      const c = copy.restartPrompt
      return h('div', {
        style: { position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.42)' },
        onPointerDown: (event) => { if (event.target === event.currentTarget) state.close() }
      },
      h('div', {
        style: {
          boxSizing: 'border-box', width: 'min(420px, calc(100vw - 48px))', padding: '20px', borderRadius: '14px',
          border: '0.5px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3))',
          background: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, #fff))',
          boxShadow: '0 18px 48px rgba(0,0,0,.42)', color: 'var(--dsw-alias-label-primary, inherit)'
        },
        role: 'dialog', 'aria-modal': 'true', 'aria-label': c.title
      },
      h('h3', { style: { margin: '0 0 10px', fontSize: '16px', fontWeight: 650, lineHeight: '24px' } }, c.title),
      h('p', { style: { margin: '0 0 8px', fontSize: '14px', lineHeight: '22px', color: 'var(--dsw-alias-label-secondary, #666)' } }, c.body),
      state.ask.ok === false
        ? h('p', { style: { margin: '0 0 8px', fontSize: '14px', lineHeight: '22px', color: 'var(--dsw-alias-state-warning-primary, #9a6700)' } }, c.unknown)
        : state.ask.running > 0
          ? h('p', { style: { margin: '0 0 8px', fontSize: '14px', lineHeight: '22px', color: 'var(--dsw-alias-state-warning-primary, #9a6700)' } }, c.running(state.ask.running))
          : null,
      state.ask.error ? h('p', { style: { margin: '0 0 8px', fontSize: '13px', lineHeight: '20px', color: 'var(--dsw-alias-state-error-primary, #c0392b)' } }, c.failed(state.ask.error)) : null,
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '18px' } },
        h('button', {
          type: 'button', disabled: state.busy, onClick: state.close,
          style: {
            border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.4))', borderRadius: '8px', background: 'transparent',
            color: 'inherit', padding: '4px 12px', fontSize: '13px', lineHeight: '20px', cursor: 'default'
          }
        }, c.later),
        h('button', {
          type: 'button', disabled: state.busy, onClick: state.confirm,
          style: {
            border: '1px solid transparent', borderRadius: '8px', background: '#4D6BFE', color: '#fff',
            padding: '4px 12px', fontSize: '13px', lineHeight: '20px', cursor: state.busy ? 'default' : 'pointer', opacity: state.busy ? 0.7 : 1
          }
        }, state.busy ? c.restarting : c.now)
      )
      ))
    }

    // ── self-update ──────────────────────────────────────────────────────────
    // The Host reads the site's version manifest; this side shows its answer
    // and asks the Host to install when the user says so. Module-level so the
    // answer and the dialog survive remounts of the panel.
    const UPDATE = {
      state: null,   // last answer from /update/state
      busy: false,   // an install request is in flight
      error: '',     // why the last install attempt failed
      notice: '',    // set once the newer build is installed
      open: false    // whether the confirm dialog is showing
    }
    const updateListeners = new Set()
    /** The sidebar row's text: the panel name, plus a marker when an update is on offer. */
    const panelLabel = () => (UPDATE.state?.available === true ? '智连工具箱 · 新版本' : '智连工具箱')
    /** Re-registers the sidebar row so a changed label is picked up; set inside apply(). */
    let syncPanelLabel = () => {}
    const notifyUpdate = () => { for (const listener of [...updateListeners]) listener() }
    const useUpdate = () => {
      const [, redraw] = React.useState(0)
      React.useEffect(() => {
        const listener = () => redraw((n) => n + 1)
        updateListeners.add(listener)
        return () => updateListeners.delete(listener)
      }, [])
      return UPDATE
    }

    /** Read the Host's answer once on mount, then every 10 minutes while the panel is open. */
    const readUpdateState = async () => {
      try {
        const response = await fetch(`${API}/update/state`, { cache: 'no-store' })
        if (!response.ok) return
        UPDATE.state = await response.json()
        notifyUpdate()
        syncPanelLabel()
      } catch {
        /* the Host is unavailable; the next read decides */
      }
    }

    async function runUpdate() {
      if (UPDATE.busy) return
      UPDATE.busy = true
      UPDATE.error = ''
      notifyUpdate()
      try {
        const response = await fetch(`${API}/update/install`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}'
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok || data.ok !== true) {
          UPDATE.error = String(data.error ?? `HTTP ${response.status}`)
        } else {
          UPDATE.notice = '新版本已安装，重启 DSH 后生效'
          UPDATE.state = { ...(UPDATE.state ?? {}), available: false }
          UPDATE.open = false
          syncPanelLabel()
        }
      } catch (error) {
        UPDATE.error = String(error?.message ?? error)
      } finally {
        UPDATE.busy = false
        notifyUpdate()
      }
    }

    /** Small tag beside the panel title: the installed version, or a red "new version" marker. */
    const UpdateTag = () => {
      const u = useUpdate()
      const state = u.state
      if (state === null) return null
      if (state.available === true) {
        return h('span', {
          title: `有新版本 v${state.latest}`,
          role: 'button',
          onClick: () => { UPDATE.open = true; notifyUpdate() },
          style: {
            display: 'inline-flex', alignItems: 'center', padding: '0 8px', borderRadius: '999px', cursor: 'pointer',
            fontSize: '11px', lineHeight: '18px', fontWeight: 600, whiteSpace: 'nowrap', letterSpacing: '0.02em',
            color: '#ffffff', background: '#e5484d'
          }
        }, `新版本 v${state.latest}`)
      }
      const version = typeof state.version === 'string' && state.version !== 'unknown' ? state.version : ''
      return version === '' ? null : h('span', {
        style: {
          display: 'inline-flex', padding: '0 6px', borderRadius: '999px', fontSize: '11px', lineHeight: '18px',
          color: 'var(--dsw-alias-label-tertiary, #888)', background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.12))'
        }
      }, `v${version}`)
    }

    /** Confirm dialog: update now or later. */
    const UpdateDialog = () => {
      const u = useUpdate()
      const state = u.state
      if (state === null || state.available !== true || u.open !== true) return null
      const btn = (label, onClick, primary, disabled) =>
        h('button', {
          type: 'button', onClick, disabled: disabled === true,
          style: {
            border: primary ? '1px solid #3D57D6' : '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.4))',
            borderRadius: '8px', background: primary ? '#4D6BFE' : 'transparent',
            color: primary ? '#fff' : 'inherit', padding: '4px 12px', fontSize: '13px', lineHeight: '20px',
            cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1
          }
        }, label)
      return h('div', {
        role: 'dialog', 'aria-modal': 'true', 'aria-label': '更新插件',
        style: { position: 'fixed', inset: 0, zIndex: 1300, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.42)' },
        onClick: () => { UPDATE.open = false; notifyUpdate() }
      }, h('div', {
        style: {
          boxSizing: 'border-box', width: 'min(440px, calc(100vw - 48px))', padding: '20px', borderRadius: '14px',
          border: '0.5px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3))',
          background: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, #fff))',
          boxShadow: '0 18px 48px rgba(0,0,0,.42)', color: 'var(--dsw-alias-label-primary, inherit)',
          display: 'flex', flexDirection: 'column', gap: '10px'
        },
        onClick: (event) => event.stopPropagation()
      },
        h('h3', { style: { margin: '0 0 4px', fontSize: '16px', fontWeight: 650, lineHeight: '24px' } }, '发现新版本'),
        h('p', { style: { margin: 0, fontSize: '14px', lineHeight: '22px', color: 'var(--dsw-alias-label-secondary, #666)' } },
          `当前 v${state.version}，可以更新到 v${state.latest}。更新由 DSH 的插件管理器安装，完成后需要重启 DSH 才能生效。`),
        u.busy ? h('p', { style: { margin: 0, fontSize: '13px', lineHeight: '20px', color: 'var(--dsw-alias-label-tertiary, #888)' } }, '正在安装，请稍候…') : null,
        u.error === '' ? null : h('p', { style: { margin: 0, fontSize: '13px', lineHeight: '20px', color: '#e5484d' } }, `更新失败：${u.error}`),
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '10px' } },
          btn('稍后', () => { UPDATE.open = false; notifyUpdate() }, false, u.busy),
          btn(u.busy ? '安装中…' : '立即更新', runUpdate, true, u.busy)
        )
      ))
    }

    function ToolboxSection({ ctx }) {
      const [copy] = React.useState(() =>
        ctx.locale.getSnapshot().active === 'en' ? BOX_COPY.en : BOX_COPY.zh
      )
      const [modules, setModules] = React.useState(null)
      const [mcp, setMcp] = React.useState(null)
      const [preset, setPreset] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [error, setError] = React.useState('')
      const [modulesError, setModulesError] = React.useState('')
      const [mcpError, setMcpError] = React.useState('')
      const [presetRestart, setPresetRestart] = React.useState(false)
      const restartState = useRestartAsk()
      const [recs, setRecs] = React.useState(null)
      const [copied, setCopied] = React.useState('')
      const update = useUpdate()

      // Every hook must run while the state request is still pending. An early
      // loading return would add hooks after the data arrives and crash React.
      const loading = modules === null && modulesError === ''

      const reload = React.useCallback(async () => {
        const [m, s, p, r] = await Promise.allSettled([boxGet(SETTINGS), boxGet(MCP_STATE), boxGet(PRESET_STATE), boxGet(RECS_STATE)])
        if (m.status === 'fulfilled') {
          setModules(m.value.modules)
          setModulesError('')
        } else {
          setModulesError(copy.failed(String(m.reason?.message ?? m.reason)))
        }
        if (s.status === 'fulfilled') {
          setMcp(s.value)
          setMcpError('')
        } else {
          setMcpError(copy.failed(String(s.reason?.message ?? s.reason)))
        }
        if (p.status === 'fulfilled') setPreset(p.value)
        if (r.status === 'fulfilled') setRecs(r.value)
      }, [copy])

      React.useEffect(() => { void reload() }, [reload])

      // Self-update: read once on mount, then every 10 minutes while the panel is open.
      React.useEffect(() => {
        void readUpdateState()
        const timer = setInterval(() => { void readUpdateState() }, 10 * 60 * 1000)
        return () => clearInterval(timer)
      }, [])

      const flip = async (key) => {
        setBusy(key)
        setError('')
        try {
          const data = await boxPost(MODULES, { [key]: !(modules?.[key] === true) })
          setModules(data.modules)
        } catch (e) {
          setError(copy.failed(String(e?.message ?? e)))
        } finally {
          setBusy('')
        }
      }

      const mcpActionCall = async (label, url) => {
        setBusy(label)
        setError('')
        try {
          const data = await boxPost(url, {})
          await reload()
          if (label === 'login') pollUntilAuthorized()
          if (data?.restartRequired === true) void restartState.open()
        } catch (e) {
          setError(copy.failed(String(e?.message ?? e)))
          setBusy('')
        }
      }

      // 浏览器授权在本页之外完成：轮询 /mcp/state 直到令牌落地（两分钟上限）。
      const pollUntilAuthorized = () => {
        let tries = 0
        const tick = async () => {
          tries += 1
          try {
            const st = await boxGet(MCP_STATE)
            setMcp(st)
            setMcpError('')
            if (st.authorized === true || tries >= 40) {
              setBusy('')
              return
            }
          } catch {
            /* 宿主重启期间继续轮询 */
          }
          setTimeout(tick, 3000)
        }
        void tick()
      }

      const presetActionCall = async (action, key) => {
        setBusy('preset:' + key + ':' + action)
        setError('')
        try {
          const data = await boxPost(action === 'enable' ? PRESET_ENABLE : PRESET_DISABLE, { preset: key })
          await reload()
          if (data?.restartRequired === true) {
            setPresetRestart(true)
            void restartState.open()
          }
        } catch (e) {
          setError(copy.failed(String(e?.message ?? e)))
        } finally {
          setBusy('')
        }
      }

      // 与设置页其它分区共享同一套样式词汇：圆角卡片 + 行内右侧操作区。
      const S = {
        page: { display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '720px', color: 'var(--dsw-alias-label-primary, inherit)' },
        head: { display: 'flex', flexDirection: 'column', gap: '4px' },
        title: { margin: 0, fontSize: '18px', lineHeight: '28px', fontWeight: 600 },
        intro: { margin: 0, fontSize: '13px', lineHeight: '20px', color: 'var(--dsw-alias-label-tertiary, #666)' },
        card: { border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.26))', borderRadius: '12px', padding: '2px 16px' },
        row: (last) => ({ display: 'flex', alignItems: 'center', gap: '12px', padding: '13px 0', borderBottom: last === true ? 'none' : '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.16))', flexWrap: 'wrap' }),
        // 两个模式并排：窄容器自动折回单列（设置页内容区约 525px，两列各约 250px）。
        presetGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', columnGap: '28px', alignItems: 'start' },
        rowMain: { flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' },
        rowTitle: { fontSize: '14px', lineHeight: '22px', fontWeight: 500 },
        rowDesc: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary, #666)' },
        actions: { display: 'inline-flex', alignItems: 'center', gap: '8px', marginLeft: 'auto', flexWrap: 'wrap' },
        note: { margin: 0, fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary, #666)' },
        warn: { margin: 0, fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-state-warning-primary, #9a6700)' },
        err: { margin: 0, fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-state-error-primary, #c0392b)' },
        scrim: { position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.42)' },
        dialog: { boxSizing: 'border-box', width: 'min(420px, calc(100vw - 48px))', padding: '20px', borderRadius: '14px', border: '0.5px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3))', background: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, #fff))', boxShadow: '0 18px 48px rgba(0,0,0,.42)', color: 'var(--dsw-alias-label-primary, inherit)' },
        dialogTitle: { margin: '0 0 10px', fontSize: '16px', fontWeight: 650, lineHeight: '24px' },
        dialogBody: { margin: '0 0 8px', fontSize: '14px', lineHeight: '22px', color: 'var(--dsw-alias-label-secondary, #666)' },
        dialogActions: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '18px' }
      }

      const btn = (label, onClick, primary, disabled) =>
        h('button', {
          type: 'button',
          onClick,
          disabled: disabled === true,
          style: {
            border: primary ? '1px solid #3D57D6' : '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.4))',
            borderRadius: '8px',
            background: primary ? '#4D6BFE' : 'transparent',
            color: primary ? '#fff' : 'inherit',
            padding: '4px 12px',
            fontSize: '13px',
            lineHeight: '20px',
            cursor: disabled ? 'default' : 'pointer',
            opacity: disabled ? 0.6 : 1
          }
        }, label)

      const tag = (text, ok) =>
        h('span', {
          style: {
            display: 'inline-flex', alignItems: 'center', padding: '0 8px', borderRadius: '999px', fontSize: '12px', lineHeight: '20px', whiteSpace: 'nowrap',
            color: ok ? 'var(--dsw-alias-state-success-primary, #1a7f37)' : 'var(--dsw-alias-label-tertiary, #666)',
            background: ok ? 'var(--dsw-alias-state-success-surface, rgba(26,127,55,.12))' : 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.1))'
          }
        }, text)

      const Row = (props) => h('div', { style: S.row(props.last) },
        h('div', { style: S.rowMain },
          h('div', { style: S.rowTitle }, props.title),
          props.desc === undefined || props.desc === null ? null : h('div', { style: S.rowDesc }, props.desc)
        ),
        h('div', { style: S.actions }, props.status, props.actions)
      )

      const c = copy

      const installPrompt = (p) => [
        '请帮我安装 DSH 插件「' + p.title + '」（' + p.id + '）：',
        '1) 在当前 profile 执行 `' + p.install + '`；',
        '2) 安装完成后重启 DSH；',
        '3) 确认设置里出现对应分区，并把结果告诉我；如果失败，把完整报错贴给我。',
        recs?.market === true ? '也可以直接在插件市场搜索「' + p.search + '」安装。' : ''
      ].filter(Boolean).join('\n')

      const doCopy = async (text, id) => {
        let ok = false
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text)
            ok = true
          }
        } catch {
          ok = false
        }
        setCopied(ok ? id : '')
        if (ok) setTimeout(() => setCopied(''), 4000)
      }
      const mcpStatus = mcp?.authorized === true ? c.mcp.authorized : c.mcp.unauthorized
      const presetOn = (key) => (preset?.presets ?? []).find((p) => p.key === key)?.enabled === true
      return h('div', { style: S.page },
        h('div', { style: S.head },
          h('h2', { style: S.title }, c.title),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, h(UpdateTag)),
          h('p', { style: S.intro }, c.intro)
        ),
        error === '' ? null : h('p', { style: S.err }, error),
        modulesError === '' ? null : h('p', { style: S.err }, modulesError),
        React.createElement(UpdateDialog),
        update.notice === '' ? null : h('p', { style: S.note }, update.notice),
        h('div', { style: S.card },
          loading ? h('div', { style: S.note }, copy.busy) : null,
          loading ? null : h(React.Fragment, null,
            Row({
              title: c.restart.title,
              desc: c.restart.desc,
              status: tag(modules.restart === true ? c.restart.on : c.restart.off, modules.restart === true)
            }),
            Row({
              title: c.clear.title,
              desc: c.clear.desc,
              status: tag(modules.clear === true ? c.clear.on : c.clear.off, modules.clear === true),
              actions: btn(modules.clear === true ? c.clear.disable : c.clear.enable, () => flip('clear'), modules.clear !== true, busy !== '')
            }),
            Row({
              title: c.mcp.title,
              desc: mcp?.authorized === true && mcp?.expiresAt ? c.mcp.expires(fmtTime(mcp.expiresAt)) : (mcpError === '' ? c.mcp.desc : c.mcp.desc + ' ' + mcpError),
              status: tag(mcpStatus, mcp?.authorized === true),
              actions: h(React.Fragment, null,
                mcp?.authorized === true ? btn(c.mcp.refresh, () => mcpActionCall('refresh', MCP_REFRESH)) : null,
                mcp?.legacyBlock === true && mcp?.enabled !== true
                  ? btn(c.mcp.disable, () => mcpActionCall('toggle', MCP_DISABLE))
                  : mcp?.authorized === true
                    ? btn(mcp?.enabled === true ? c.mcp.disable : c.mcp.enable, () => mcpActionCall('toggle', mcp?.enabled === true ? MCP_DISABLE : MCP_ENABLE), mcp?.enabled !== true)
                    : btn(c.mcp.login, () => mcpActionCall('login', MCP_LOGIN), true)
              )
            }),
            h('div', { style: S.presetGrid, 'data-testid': 'preset-modes' },
              Row({
                title: c.preset.title,
                desc: c.preset.desc,
                status: tag(presetOn('regular') ? c.preset.on : c.preset.off, presetOn('regular')),
                actions: btn(presetOn('regular') ? c.preset.disable : c.preset.enable, () => presetActionCall(presetOn('regular') ? 'disable' : 'enable', 'regular'), presetOn('regular') !== true, busy !== ''),
                last: true
              }),
              Row({
                title: c.presetFull.title,
                desc: c.presetFull.desc,
                status: tag(presetOn('full') ? c.presetFull.on : c.presetFull.off, presetOn('full')),
                actions: btn(presetOn('full') ? c.presetFull.disable : c.presetFull.enable, () => presetActionCall(presetOn('full') ? 'disable' : 'enable', 'full'), presetOn('full') !== true, busy !== ''),
                last: true
              })
            )
          )
        ),
        mcp?.restartRequired === true ? h('p', { style: S.warn }, c.mcp.restartNeeded) : null,
        mcp?.bridgeInstalled === false ? h('p', { style: S.err }, c.mcp.bridgeMissing) : null,
        presetRestart ? h('p', { style: S.warn }, c.preset.restartNeeded) : null,
        h(RestartAskDialog, { copy: c, state: restartState }),
        (recs?.plugins ?? []).length === 0 ? null : h('div', { style: S.card, 'data-testid': 'recommended-plugins' },
          h('div', { style: S.head },
            h('div', { style: S.title }, c.recs.title),
            h('p', { style: S.intro }, c.recs.intro)
          ),
          ...(recs.plugins).map((p) => h('div', { key: p.id, style: { ...S.row(false), flexWrap: 'wrap' } },
            h('div', { style: S.rowMain },
              h('div', { style: S.rowTitle }, p.title),
              h('div', { style: S.rowDesc }, p.desc),
              h('div', { style: { ...S.rowDesc, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' } }, p.install)
            ),
            h('div', { style: S.actions },
              tag(p.installed === true ? (p.version ? c.recs.installed + ' ' + p.version : c.recs.installed) : c.recs.notInstalled, p.installed === true),
              p.installed === true ? null : (recs.market === true
                ? btn(c.recs.copySearch, () => doCopy(p.search, p.id), false, false)
                : null),
              p.installed === true
                ? null
                : (recs.market === true
                  ? btn(c.recs.copyPrompt, () => doCopy(installPrompt(p), p.id), false, false)
                  : btn(c.recs.copyPrompt, () => doCopy(installPrompt(p), p.id), true, false))
            ),
            copied === p.id ? h('div', { style: { flexBasis: '100%', fontSize: '11px', lineHeight: '16px', color: 'var(--dsw-alias-state-success-primary, #1a7f37)' } }, recs.market === true ? c.recs.copiedMarket : c.recs.copiedPrompt) : null
          ))
        ),
      )
    }
    // ── 侧栏入口（插件市场上方）+ 主面板 ────────────────────────────────────
    // 设置页里的同一套界面挂到侧栏面板行：插件市场行 order=1，工具箱放它上面（0.5）。
    // 行的 id 对应 main 面板 key，点击由侧栏接管（selectPanel），内容渲染在主列。
    const PANEL_ID = 'zhilian-box'
    const PANEL_ORDER = 0.5

    /** 主列里的工具箱页面：整页可滚动，内容与设置页一致。 */
    function PanelPage({ ctx }) {
      return h('div', { style: { height: '100%', overflowY: 'auto', padding: '24px 28px' } },
        h(ToolboxSection, { ctx })
      )
    }


    /** Small toolbox glyph for the settings sidebar and the sidebar panel row. */
    function BoxNavIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 16
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
        h('path', {
          d: 'M21 7.5 12 3 3 7.5v9L12 21l9-4.5v-9ZM3 7.5 12 12m0 0 9-4.5M12 12v9',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round'
        })
      )
    }

    // ── 左侧侧栏面板行（sidebar.panellist）─────────────────────────────────
    // 官方侧栏（@deepseek-ai/dsh-client-ui-sidebar）按 sidebar.panellist 注册
    // 行：点击 -> layout.selectPanel(id)。宿主插件页面板 id 是 'plugins'
    // （dsh-client-ui-plugin-manager PANEL_ID），市场面板 id 是 'dsh-market'
    // （dshmarket SIDEBAR_PANEL_ID）。order 越小越靠上。
    function ZhilianPanelIcon() {
      // 智连「连」结：两个相扣的环
      return h(
        'svg',
        { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
        h('path', {
          d: 'M9.5 14.5 14.5 9.5M10 7.5a3.5 3.5 0 1 0 0 7c1.2 0 2.26-.6 2.9-1.5M14 16.5a3.5 3.5 0 1 0 0-7c-.7 0-1.35.2-1.9.55',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round'
        })
      )
    }

    return {
      /** For the plugin's own offline checks. */
      _internal: { readUpdateState, UPDATE },
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(
          () =>
            ctx.slots.inject('shell.overlay', () =>
              ctx.slots.register(
                { name: 'shell.overlay', id: 'dsh-zhilian-box', order: 100 },
                () => h(RestartCenter, { ctx }),
              ),
            ),
          'dsh-zhilian-box: chrome control',
        )
        ctx.effect(
          () =>
            ctx.slots.inject('settings.section', () =>
              ctx.slots.register(
                {
                  name: 'settings.section',
                  id: 'zhilian-box',
                  order: 37,
                  label: () => '智连工具箱'
                },
                () => h(ToolboxSection, { ctx })
              )
            ),
          'dsh-zhilian-box: settings section'
        )
        try {
          ctx.effect(
            () =>
              ctx.slots.inject('settings.section.icon', () =>
                ctx.slots.register({ name: 'settings.section.icon', id: 'zhilian-box' }, BoxNavIcon)
              ),
            'dsh-zhilian-box: settings nav icon'
          )
        } catch {
          /* older shells draw their own gear; the page still registers */
        }
        try {
          ctx.effect(
            () =>
              ctx.slots.inject('main', () =>
                ctx.slots.register(
                  { name: 'main', key: PANEL_ID },
                  () => h(PanelPage, { ctx })
                )
              ),
            'dsh-zhilian-box: main panel'
          )
          ctx.effect(
            () =>
              ctx.slots.inject('sidebar.panellist', () => {
                let unregister = ctx.slots.register(
                  { name: 'sidebar.panellist', id: PANEL_ID, order: PANEL_ORDER, label: panelLabel },
                  (owner) => h(BoxNavIcon, { size: owner?.size })
                )
                syncPanelLabel = () => {
                  unregister()
                  unregister = ctx.slots.register(
                    { name: 'sidebar.panellist', id: PANEL_ID, order: PANEL_ORDER, label: panelLabel },
                    (owner) => h(BoxNavIcon, { size: owner?.size })
                  )
                }
                return () => {
                  syncPanelLabel = () => {}
                  unregister()
                }
              }),
            'dsh-zhilian-box: sidebar panel row'
          )
        } catch {
          /* hosts without the main/panellist slots keep the settings page only */
        }
        // 侧栏行：官方 plugins 面板（id='plugins'）自带 order=0 / priority=0 的
        // 行；同名同 id 再注册一份并给 priority=-1 可在去重时胜出，把自己的
        // 图标与「插件」标签放到面板列表最顶（order 最小）。点击仍走
        // layout.selectPanel('plugins')，打开的就是官方插件页。
        try {
          ctx.effect(
            () =>
              ctx.slots.inject('sidebar.panellist', () =>
                ctx.slots.register(
                  {
                    name: 'sidebar.panellist',
                    id: 'plugins',
                    order: -1,
                    priority: -1,
                    label: () => '插件'
                  },
                  ZhilianPanelIcon
                )
              ),
            'dsh-zhilian-box: sidebar plugins row'
          )
        } catch {
          /* hosts without a sidebar slot just skip the row */
        }
      },
    }
  },
})