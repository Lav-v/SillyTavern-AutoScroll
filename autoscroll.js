// Copyright (c) 2026 Lav-v (Discord: @matt1tyahu) | License: PolyForm-Noncommercial-1.0.0
(function () {
    const hostWin = window.parent || window;
    const hostDoc = hostWin.document;

    function initInHost(win, doc) {
        try {
            if (!doc || !doc.documentElement) {
                win.setTimeout(() => initInHost(win, doc), 300);
                return;
            }
            if (typeof win.__stAutoScrollCleanup === 'function') {
                win.__stAutoScrollCleanup();
            }

            const HOST_ID = 'st-autoscroll-shadow-host';
            const SPEED_KEY = 'st_autoscroll_speed_v2';
            const POS_KEY = 'st_autoscroll_pos_v3';

            const DEFAULT_SPEED = 50;
            const NORMAL_W = 32;
            const NORMAL_H = 300;
            const NARROW_W = 22;
            const NARROW_H = 338;
            const COLLAPSED_W = 11;
            const COLLAPSED_H = 52;
            const MAX_SEGMENT_PX = 2400;
            const RESUME_DELAY_MS = 500;
            const IDLE_DELAY_MS = 4500;
            const BREATHE_MS = 4800;

            let speed = DEFAULT_SPEED;
            try {
                const saved = Number(win.localStorage.getItem(SPEED_KEY));
                if (saved >= 10 && saved <= 300) speed = saved;
            } catch {}

            let running = false;
            let atBottom = false;
            let isTyping = false;
            let narrow = false;
            let collapsed = false;
            let touchingPage = false;
            let hoveringBar = false;
            let isIdle = false;

            let winW = win.innerWidth;
            let winH = win.innerHeight;
            let lastVpW = winW;
            let lastVpH = winH;
            let maxViewportH = winH;
            let keyboardLikelyOpen = false;
            let keyboardReservePx = 4;

            let dockLeft = false;
            let edgeOffsetX = 8;
            let prefY = Math.round(winH * 0.3);
            let posX = 0;
            let posY = 0;

            let activeEl = null;
            let activeAnims = [];
            let chatObserver = null;
            const opacityAnims = [];
            let speedPulseAnim = null;
            let resetSpinAnim = null;

            let segDist = 0;
            let segSpeed = DEFAULT_SPEED;
            let segRampSec = 0;
            let segRampDist = 0;
            let needSoftStart = false;

            let suppressScrollUntil = 0;
            let internalScrollUntil = 0;
            let resumeTimer = 0;
            let idleTimer = 0;
            let focusCheckTimer = 0;
            let keyboardCheckTimer = 0;
            let holdTimer = 0;
            let holdInterval = 0;
            let didHoldRepeat = false;
            let pressedBtn = null;
            let lastToggleAt = 0;

            const unsubs = [];
            function on(target, type, fn, opts) {
                target.addEventListener(type, fn, opts);
                unsubs.push([target, type, fn, opts]);
            }

            function getViewportSize() {
                const vv = win.visualViewport;
                const w = vv ? Math.min(win.innerWidth, vv.width) : win.innerWidth;
                const h = vv ? Math.min(win.innerHeight, vv.height) : win.innerHeight;
                return { w: Math.max(100, w), h: Math.max(100, h) };
            }

            function refreshKeyboardReserve() {
                if (!keyboardLikelyOpen && !isTyping) {
                    keyboardReservePx = 4;
                    return;
                }
                let reserve = keyboardLikelyOpen ? 84 : 4;
                try {
                    const sendEl = doc.getElementById('send_but') || doc.getElementById('send_form');
                    if (sendEl) {
                        const r = sendEl.getBoundingClientRect();
                        if (r.height > 0 && r.top > winH * 0.42 && r.top < winH) {
                            reserve = Math.max(reserve, Math.min((winH - r.top) + 18, Math.round(winH * 0.48)));
                        }
                    }
                } catch {}
                keyboardReservePx = Math.max(4, reserve);
            }

            function isEditableEl(el) {
                if (!el || el.nodeType !== 1) return false;
                const tag = el.tagName;
                if (tag === 'TEXTAREA' || tag === 'INPUT') {
                    if (tag === 'INPUT' && /^(checkbox|radio|range|button|submit|reset|file|color|image)$/i.test(el.type || '')) {
                        return false;
                    }
                    return !el.readOnly && !el.disabled;
                }
                return Boolean(el.isContentEditable);
            }

            function isEditableFocused() {
                return isEditableEl(doc.activeElement);
            }

            function findChatEl() {
                const chat = doc.getElementById('chat');
                if (chat) {
                    const st = win.getComputedStyle(chat);
                    if (st.display !== 'none' && st.visibility !== 'hidden') return chat;
                }
                const els = doc.querySelectorAll('main, [role="main"]');
                for (let i = 0; i < els.length; i++) {
                    const el = els[i];
                    const st = win.getComputedStyle(el);
                    if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 10) {
                        return el;
                    }
                }
                return doc.scrollingElement || doc.documentElement;
            }

            function getRemainingScroll(el) {
                return el ? (el.scrollHeight - el.clientHeight - el.scrollTop) : 0;
            }

            function isAtBottom(el) {
                return getRemainingScroll(el) <= 2;
            }

            function scheduleResume() {
                win.clearTimeout(resumeTimer);
                if (!running || isTyping || isEditableFocused()) return;
                resumeTimer = win.setTimeout(() => {
                    touchingPage = false;
                    if (running && !doc.hidden && !isTyping && !isEditableFocused()) {
                        syncUiState();
                        needSoftStart = true;
                        startGpuSegment();
                    }
                }, RESUME_DELAY_MS);
            }

            function onCaptureScroll(e) {
                if (e.target !== activeEl) return;
                if (!running) {
                    if (atBottom && getRemainingScroll(activeEl) > 6) {
                        atBottom = false;
                        syncUiState();
                    }
                    return;
                }
                const now = win.performance.now();
                if (now < suppressScrollUntil) {
                    e.stopImmediatePropagation();
                    e.stopPropagation();
                    return;
                }
                if (now >= internalScrollUntil) {
                    const wasTouching = touchingPage;
                    touchingPage = true;
                    if (activeAnims.length > 0) settleGpuSegment(false);
                    if (!wasTouching) syncUiState();
                    scheduleResume();
                }
            }

            function setSmoothLock(el, lock) {
                if (!el || !el.style) return;
                const props = lock
                    ? [['scroll-behavior', 'auto'], ['scroll-snap-type', 'none'], ['overflow-anchor', 'none']]
                    : [['scroll-behavior'], ['scroll-snap-type'], ['overflow-anchor']];
                for (let i = 0; i < props.length; i++) {
                    if (lock) el.style.setProperty(props[i][0], props[i][1], 'important');
                    else el.style.removeProperty(props[i][0]);
                }
            }

            function stopChatObserver() {
                if (chatObserver) {
                    chatObserver.disconnect();
                    chatObserver = null;
                }
            }

            function hasMesMutation(nodes) {
                for (let i = 0; i < nodes.length; i++) {
                    const n = nodes[i];
                    if (n.nodeType === 1 && n.classList && n.classList.contains('mes')) return true;
                }
                return false;
            }

            function startChatObserver(el) {
                stopChatObserver();
                if (!el || typeof win.MutationObserver !== 'function') return;
                chatObserver = new win.MutationObserver((mutations) => {
                    if (!running || touchingPage || doc.hidden || isTyping) return;
                    if (activeAnims.length > 0) {
                        const anchor = activeAnims[0].effect && activeAnims[0].effect.target;
                        if (anchor && !anchor.isConnected) {
                            stopRunning(false);
                            return;
                        }
                    }
                    for (let i = 0; i < mutations.length; i++) {
                        if (hasMesMutation(mutations[i].addedNodes) || hasMesMutation(mutations[i].removedNodes)) {
                            if (activeAnims.length > 0) settleGpuSegment(true);
                            return;
                        }
                    }
                });
                chatObserver.observe(el, { childList: true });
            }

            function bindTargetEl(el) {
                if (activeEl === el) return;
                stopChatObserver();
                if (activeEl) setSmoothLock(activeEl, false);
                activeEl = el;
                if (activeEl && running) {
                    setSmoothLock(activeEl, true);
                    startChatObserver(activeEl);
                }
            }

            function settleGpuSegment(continueNext) {
                if (!activeEl) return;

                let moved = 0;
                let canApplyScroll = true;
                if (activeAnims.length > 0) {
                    const master = activeAnims[0];
                    const firstTarget = master.effect && master.effect.target;
                    if (firstTarget && !firstTarget.isConnected) {
                        canApplyScroll = false;
                    } else if (master.playState === 'finished') {
                        moved = segDist;
                    } else if (typeof master.currentTime === 'number' && master.currentTime > 0) {
                        const tSec = master.currentTime / 1000;
                        moved = segRampSec > 0
                            ? (tSec <= segRampSec ? segRampDist * (tSec / segRampSec) ** 2 : segRampDist + (tSec - segRampSec) * segSpeed)
                            : tSec * segSpeed;
                        moved = Math.min(segDist, Math.max(0, moved));
                    }
                    master.onfinish = null;
                }

                const now = win.performance.now();
                if (continueNext) suppressScrollUntil = now + 60;
                if (canApplyScroll && moved > 0.5) {
                    internalScrollUntil = now + 60;
                    activeEl.scrollTop += moved;
                }

                for (let i = 0; i < activeAnims.length; i++) {
                    try { activeAnims[i].cancel(); } catch {}
                }
                activeAnims.length = 0;
                segDist = 0;
                segRampSec = 0;
                segRampDist = 0;

                if (continueNext && running && !touchingPage && !doc.hidden && !isTyping) {
                    startGpuSegment();
                }
            }

            function startGpuSegment() {
                if (!running || touchingPage || doc.hidden || isTyping) return;
                if (activeAnims.length > 0) settleGpuSegment(false);
                bindTargetEl(findChatEl());
                if (!activeEl) return;

                if (isAtBottom(activeEl)) {
                    needSoftStart = false;
                    stopRunning(true);
                    return;
                }

                setSmoothLock(activeEl, true);
                if (!chatObserver) startChatObserver(activeEl);

                const remaining = getRemainingScroll(activeEl);
                const dist = Math.min(remaining, Math.max(MAX_SEGMENT_PX, speed * 10));
                const chatRect = activeEl.getBoundingClientRect();
                const minTop = chatRect.top - 250;
                const maxBottom = chatRect.bottom + dist + 250;
                const children = activeEl.children;
                const targets = [];

                for (let i = 0; i < children.length; i++) {
                    const ch = children[i];
                    if (ch.tagName === 'STYLE' || ch.tagName === 'SCRIPT') continue;
                    const r = ch.getBoundingClientRect();
                    if (r.height <= 0) continue;
                    if (r.top > maxBottom && targets.length > 0) break;
                    if (r.bottom >= minTop && r.top <= maxBottom) targets.push(ch);
                }

                if (targets.length === 0) {
                    needSoftStart = false;
                    stopRunning(true);
                    return;
                }

                segDist = dist;
                segSpeed = speed;

                const rampSec = speed < 30 ? 0.72 : 0.55;
                const rampDist = 0.5 * speed * rampSec;
                const useSoft = needSoftStart && dist > rampDist * 1.4 && dist > 10;
                needSoftStart = false;

                let keyframes;
                let durationMs;
                if (useSoft) {
                    const totalSec = rampSec + ((dist - rampDist) / speed);
                    segRampSec = rampSec;
                    segRampDist = rampDist;
                    durationMs = totalSec * 1000;
                    keyframes = [
                        { transform: 'translate3d(0, 0, 0)', offset: 0, easing: 'cubic-bezier(0.3333, 0, 0.6667, 0.3333)' },
                        { transform: 'translate3d(0, -' + rampDist + 'px, 0)', offset: rampSec / totalSec, easing: 'linear' },
                        { transform: 'translate3d(0, -' + dist + 'px, 0)', offset: 1 }
                    ];
                } else {
                    segRampSec = 0;
                    segRampDist = 0;
                    durationMs = (dist / speed) * 1000;
                    keyframes = [
                        { transform: 'translate3d(0, 0, 0)' },
                        { transform: 'translate3d(0, -' + dist + 'px, 0)' }
                    ];
                }

                const timing = { duration: durationMs, easing: 'linear', fill: 'forwards' };
                for (let i = 0; i < targets.length; i++) {
                    const anim = targets[i].animate(keyframes, timing);
                    if (i === 0) {
                        anim.onfinish = () => {
                            if (!running || touchingPage || doc.hidden || isTyping) return;
                            settleGpuSegment(true);
                        };
                    }
                    activeAnims.push(anim);
                }
            }

            const shadowHost = doc.createElement('div');
            shadowHost.id = HOST_ID;
            shadowHost.style.cssText = 'position:fixed !important;left:0 !important;top:0 !important;width:0 !important;height:0 !important;overflow:visible !important;z-index:2147483647 !important;pointer-events:none !important;';
            const shadow = shadowHost.attachShadow({ mode: 'open' });

            const styleEl = doc.createElement('style');
            styleEl.textContent = `
                * {
                    box-sizing: border-box;
                    user-select: none;
                    -webkit-user-select: none;
                    touch-action: none;
                    -webkit-tap-highlight-color: transparent;
                }
                @keyframes st-breathe {
                    0%, 100% { opacity: 0.64; }
                    50% { opacity: 1; }
                }
                /* 宽版 32×300：按钮 32px 高、垂直间距 6px、上下各 142px 绝对居中 */
                .bar {
                    --ease-spring: cubic-bezier(0.22, 1, 0.36, 1);
                    --ease-pop: cubic-bezier(0.22, 1, 0.36, 1);
                    --dur-morph: 0.32s;
                    --c-accent: rgba(255, 255, 255, 0.78);
                    --c-dot: rgba(255, 255, 255, 0.38);
                    --c-tab-bg: rgba(20, 22, 30, 0.62);
                    --c-tab-bd: rgba(255, 255, 255, 0.28);
                    --c-glow: transparent;
                    position: fixed;
                    left: 0;
                    top: 0;
                    pointer-events: auto;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    width: 32px;
                    height: 300px;
                    padding: 6px 3px;
                    overflow: hidden;
                    border-radius: 15px;
                    background: rgba(18, 20, 28, 0.58);
                    backdrop-filter: blur(18px) saturate(170%);
                    -webkit-backdrop-filter: blur(18px) saturate(170%);
                    color: #fff;
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
                    border: 1px solid rgba(255, 255, 255, 0.2);
                    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
                    opacity: 1;
                    contain: layout style paint;
                    backface-visibility: hidden;
                    will-change: transform, opacity;
                    transition:
                        transform var(--dur-morph) var(--ease-spring),
                        width var(--dur-morph) var(--ease-spring),
                        height var(--dur-morph) var(--ease-spring),
                        padding var(--dur-morph) var(--ease-spring),
                        border-radius var(--dur-morph) var(--ease-spring),
                        background-color 0.24s ease,
                        border-color 0.24s ease,
                        box-shadow 0.24s ease;
                }
                @supports (transition-timing-function: linear(0, 1)) {
                    .bar {
                        --ease-spring: linear(0, 0.098 5%, 0.299 10%, 0.631 18%, 0.901 28%, 1.008 38%, 1.028 47%, 1.017 60%, 1.002 78%, 1);
                        --ease-pop: linear(0, 0.38 11%, 0.94 25%, 1.22 42%, 1.06 60%, 0.97 76%, 1.005 89%, 1);
                        --dur-morph: 0.42s;
                    }
                }
                .bar[data-state="running"] {
                    --c-accent: #4ade80;
                    --c-dot: #4ade80;
                    --c-tab-bg: rgba(21, 128, 61, 0.72);
                    --c-tab-bd: rgba(74, 222, 128, 0.85);
                    --c-glow: rgba(74, 222, 128, 0.45);
                }
                .bar[data-state="interrupted"] {
                    --c-accent: #facc15;
                    --c-dot: #facc15;
                    --c-tab-bg: rgba(161, 98, 7, 0.74);
                    --c-tab-bd: rgba(250, 204, 21, 0.85);
                    --c-glow: rgba(250, 204, 21, 0.45);
                }
                .bar[data-state="bottom"] {
                    --c-accent: #38bdf8;
                    --c-dot: #38bdf8;
                    --c-tab-bg: rgba(14, 72, 108, 0.74);
                    --c-tab-bd: rgba(56, 189, 248, 0.85);
                    --c-glow: rgba(56, 189, 248, 0.45);
                }
                .bar[data-state="typing"] {
                    --c-accent: #c084fc;
                    --c-dot: #c084fc;
                    --c-tab-bg: rgba(88, 28, 135, 0.74);
                    --c-tab-bd: rgba(192, 132, 252, 0.85);
                    --c-glow: rgba(192, 132, 252, 0.45);
                }
                .bar.dragging {
                    transition: none !important;
                }
                .wrap {
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 6px;
                    width: 24px;
                    opacity: 1;
                    transform: scale(1);
                    transform-origin: center center;
                    transition:
                        width var(--dur-morph) var(--ease-spring),
                        gap var(--dur-morph) var(--ease-spring),
                        opacity 0.18s ease,
                        transform var(--dur-morph) var(--ease-spring);
                }
                .handle {
                    width: 24px;
                    height: 18px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    cursor: grab;
                    transition: width var(--dur-morph) var(--ease-spring), height var(--dur-morph) var(--ease-spring);
                }
                .grip {
                    width: 12px;
                    height: 3px;
                    border-radius: 99px;
                    background: rgba(255, 255, 255, 0.46);
                    transition: width var(--dur-morph) var(--ease-spring);
                }
                .btn {
                    position: relative;
                    width: 24px;
                    height: 32px;
                    border-radius: 10px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    color: rgba(255, 255, 255, 0.96);
                    background: rgba(255, 255, 255, 0.12);
                    border: 1px solid rgba(255, 255, 255, 0.12);
                    cursor: pointer;
                    transition:
                        width var(--dur-morph) var(--ease-spring),
                        height var(--dur-morph) var(--ease-spring),
                        border-radius var(--dur-morph) var(--ease-spring),
                        transform 0.38s var(--ease-pop),
                        background-color 0.22s ease,
                        border-color 0.22s ease,
                        box-shadow 0.24s ease;
                }
                .btn svg {
                    transition: transform var(--dur-morph) var(--ease-spring), opacity 0.2s ease;
                }
                .btn.play .play-icon,
                .btn.play .pause-icon {
                    position: absolute;
                    transition: transform 0.32s var(--ease-spring), opacity 0.18s ease;
                }
                .btn.play .play-icon { opacity: 1; transform: scale(1) rotate(0deg); }
                .btn.play .pause-icon { opacity: 0; transform: scale(0.45) rotate(-45deg); }
                .bar[data-state="running"] .btn.play .play-icon,
                .bar[data-state="interrupted"] .btn.play .play-icon {
                    opacity: 0;
                    transform: scale(0.45) rotate(45deg);
                }
                .bar[data-state="running"] .btn.play .pause-icon,
                .bar[data-state="interrupted"] .btn.play .pause-icon {
                    opacity: 1;
                    transform: scale(1) rotate(0deg);
                }
                .bar[data-state="running"] .btn.play,
                .bar[data-state="interrupted"] .btn.play {
                    background: rgba(34, 197, 94, 0.68);
                    border-color: rgba(134, 239, 172, 0.5);
                    box-shadow: 0 0 12px rgba(74, 222, 128, 0.35);
                }
                .speed-group {
                    width: 24px;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 3px;
                    border: 0 solid rgba(255, 255, 255, 0.14);
                    padding: 0;
                    background: transparent;
                    border-radius: 10px;
                    transition:
                        width var(--dur-morph) var(--ease-spring),
                        padding var(--dur-morph) var(--ease-spring),
                        gap var(--dur-morph) var(--ease-spring),
                        border-radius var(--dur-morph) var(--ease-spring),
                        background-color 0.26s ease,
                        border-color 0.26s ease;
                }
                .speed {
                    font-size: 11px;
                    color: rgba(255, 255, 255, 0.95);
                    font-weight: 700;
                    text-align: center;
                    width: 24px;
                    line-height: 16px;
                    height: 16px;
                    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.6);
                    font-variant-numeric: tabular-nums;
                    transform-origin: center center;
                    transition: width var(--dur-morph) var(--ease-spring), font-size var(--dur-morph) var(--ease-spring);
                }
                .btn-txt {
                    font-size: 9px;
                    font-weight: 600;
                    line-height: 10px;
                    white-space: pre-line;
                    text-align: center;
                    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
                    transition: opacity 0.16s ease, transform var(--dur-morph) var(--ease-spring);
                }
                .btn-sym {
                    position: absolute;
                    opacity: 0;
                    transition: opacity 0.18s ease, transform var(--dur-morph) var(--ease-spring);
                }
                .bar:not(.dock-left) .btn.mode .btn-sym { transform: scale(0.45) rotate(180deg); }
                .bar.dock-left .btn.mode .btn-sym { transform: scale(0.45) rotate(0deg); }
                .bar:not(.dock-left) .btn.fold .btn-sym { transform: scale(0.45) rotate(0deg); }
                .bar.dock-left .btn.fold .btn-sym { transform: scale(0.45) rotate(180deg); }
                .btn.pressed {
                    transform: scale(0.86);
                    background: rgba(255, 255, 255, 0.28);
                    border-color: rgba(255, 255, 255, 0.32);
                    transition-duration: 0.07s;
                    transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
                }
                .bar[data-state="running"] .btn.play.pressed,
                .bar[data-state="interrupted"] .btn.play.pressed {
                    background: rgba(74, 222, 128, 0.84);
                    border-color: rgba(187, 247, 208, 0.72);
                }
                .indicator {
                    width: 24px;
                    height: 18px;
                    background: transparent;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: center;
                    gap: 2px;
                    transition:
                        width var(--dur-morph) var(--ease-spring),
                        height var(--dur-morph) var(--ease-spring),
                        gap var(--dur-morph) var(--ease-spring);
                }
                .led {
                    width: 6px;
                    height: 6px;
                    flex-shrink: 0;
                    border-radius: 50%;
                    background: var(--c-dot);
                    box-shadow: 0 0 6px var(--c-glow);
                    transition: background-color 0.25s ease, box-shadow 0.25s ease;
                }
                .status {
                    font-size: 8px;
                    line-height: 10px;
                    height: 10px;
                    color: var(--c-accent);
                    font-weight: 600;
                    text-align: center;
                    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.65);
                    overflow: hidden;
                    opacity: 1;
                    transform: scale(1);
                    transition:
                        color 0.25s ease,
                        height var(--dur-morph) var(--ease-spring),
                        opacity 0.16s ease,
                        transform var(--dur-morph) var(--ease-spring);
                }
                /* 窄版 22×338：按键 40px、音量键 42px、垂直间距 6px、上下各 161px 绝对居中 */
                .bar.narrow:not(.collapsed) {
                    width: 22px;
                    height: 338px;
                    padding: 6px 2px;
                    border-radius: 10px;
                }
                .bar.narrow:not(.collapsed) .wrap { width: 16px; gap: 6px; }
                .bar.narrow:not(.collapsed) .handle { width: 16px; height: 10px; }
                .bar.narrow:not(.collapsed) .grip { width: 8px; }
                .bar.narrow:not(.collapsed) .btn { width: 16px; height: 40px; border-radius: 7px; }
                .bar.narrow:not(.collapsed) .btn svg { transform: scale(0.76); }
                .bar.narrow:not(.collapsed) .btn.play .play-icon { transform: scale(0.76) rotate(0deg); }
                .bar.narrow:not(.collapsed) .btn.play .pause-icon { transform: scale(0.35) rotate(-45deg); }
                .bar.narrow[data-state="running"]:not(.collapsed) .btn.play .play-icon,
                .bar.narrow[data-state="interrupted"]:not(.collapsed) .btn.play .play-icon {
                    transform: scale(0.35) rotate(45deg);
                }
                .bar.narrow[data-state="running"]:not(.collapsed) .btn.play .pause-icon,
                .bar.narrow[data-state="interrupted"]:not(.collapsed) .btn.play .pause-icon {
                    transform: scale(0.76) rotate(0deg);
                }
                .bar.narrow:not(.collapsed) .speed-group {
                    width: 16px;
                    padding: 1px;
                    gap: 2px;
                    border-radius: 8px;
                    background: rgba(255, 255, 255, 0.08);
                    border-width: 1px;
                }
                .bar.narrow:not(.collapsed) .speed-group .btn {
                    width: 14px;
                    height: 42px;
                    border-width: 0;
                    border-color: rgba(255, 255, 255, 0.12);
                    border-radius: 6px;
                    background: rgba(255, 255, 255, 0.1);
                }
                .bar.narrow:not(.collapsed) .speed-group .btn.pressed { background: rgba(255, 255, 255, 0.28); }
                .bar.narrow:not(.collapsed) .speed { width: 14px; font-size: 8px; letter-spacing: -0.4px; }
                .bar.narrow:not(.collapsed) .btn .btn-txt { opacity: 0; transform: scale(0.45); }
                .bar.narrow:not(.collapsed):not(.dock-left) .btn.mode .btn-sym { opacity: 1; transform: scale(0.8) rotate(180deg); }
                .bar.narrow.dock-left:not(.collapsed) .btn.mode .btn-sym { opacity: 1; transform: scale(0.8) rotate(0deg); }
                .bar.narrow:not(.collapsed):not(.dock-left) .btn.fold .btn-sym { opacity: 1; transform: scale(0.8) rotate(0deg); }
                .bar.narrow.dock-left:not(.collapsed) .btn.fold .btn-sym { opacity: 1; transform: scale(0.8) rotate(180deg); }
                .bar.narrow:not(.collapsed) .indicator { width: 16px; height: 10px; gap: 0; }
                .bar.narrow:not(.collapsed) .status { height: 0; opacity: 0; transform: scale(0.45); }
                /* 收起贴边模式 */
                .bar.collapsed {
                    width: 11px;
                    height: 52px;
                    padding: 0;
                    border-radius: 11px 0 0 11px;
                    background: var(--c-tab-bg);
                    border: 1px solid var(--c-tab-bd);
                    border-right: none;
                    box-shadow: 0 0 10px var(--c-glow), 0 3px 10px rgba(0, 0, 0, 0.32);
                    cursor: pointer;
                }
                .bar.collapsed.dock-left {
                    border-radius: 0 11px 11px 0;
                    border-right: 1px solid var(--c-tab-bd);
                    border-left: none;
                }
                .bar.collapsed[data-state="running"]:not(.dragging),
                .bar.collapsed[data-state="interrupted"]:not(.dragging),
                .bar.collapsed[data-state="typing"]:not(.dragging) {
                    animation: st-breathe 4.8s ease-in-out infinite;
                }
                .bar.collapsed .wrap { opacity: 0; transform: scale(0.75); pointer-events: none; }
                @supports (corner-shape: superellipse(1.35)) {
                    .bar { corner-shape: superellipse(1.35); border-radius: 16px; }
                    .btn { corner-shape: superellipse(1.35); border-radius: 11px; }
                    .bar.narrow:not(.collapsed) { corner-shape: superellipse(1.35); border-radius: 11px; }
                    .bar.narrow:not(.collapsed) .speed-group { corner-shape: superellipse(1.35); border-radius: 8px; }
                    .bar.narrow:not(.collapsed) .btn { corner-shape: superellipse(1.35); border-radius: 8px; }
                    .bar.narrow:not(.collapsed) .speed-group .btn { corner-shape: superellipse(1.35); border-radius: 6px; }
                    .grip { corner-shape: superellipse(1.35); }
                    .bar.collapsed { corner-shape: superellipse(1.35); border-radius: 11px 0 0 11px; }
                    .bar.collapsed.dock-left { border-radius: 0 11px 11px 0; }
                }
            `;

            const bar = doc.createElement('div');
            bar.className = 'bar';
            bar.dataset.state = 'standby';

            const contentWrap = doc.createElement('div');
            contentWrap.className = 'wrap';

            const dragHandle = doc.createElement('div');
            dragHandle.className = 'handle';
            dragHandle.title = '按住拖动位置';
            const gripPill = doc.createElement('span');
            gripPill.className = 'grip';
            dragHandle.appendChild(gripPill);

            function createSvgIcon(paths, size, cls) {
                const ns = 'http://www.w3.org/2000/svg';
                const svg = doc.createElementNS(ns, 'svg');
                svg.setAttribute('viewBox', '0 0 16 16');
                svg.setAttribute('width', String(size));
                svg.setAttribute('height', String(size));
                if (cls) svg.setAttribute('class', cls);
                svg.style.display = 'block';
                svg.style.pointerEvents = 'none';
                for (let i = 0; i < paths.length; i++) {
                    const p = doc.createElementNS(ns, 'path');
                    const cfg = paths[i];
                    p.setAttribute('d', cfg.d);
                    if (cfg.fill) {
                        p.setAttribute('fill', 'currentColor');
                    } else {
                        p.setAttribute('fill', 'none');
                        p.setAttribute('stroke', 'currentColor');
                        p.setAttribute('stroke-width', cfg.sw || '1.85');
                        p.setAttribute('stroke-linecap', 'round');
                        p.setAttribute('stroke-linejoin', 'round');
                    }
                    svg.appendChild(p);
                }
                return svg;
            }

            function mkBtn(title, cls, onTap, stepDir, iconEl) {
                const btn = doc.createElement('div');
                btn.setAttribute('role', 'button');
                btn.className = 'btn ' + cls;
                btn.title = title;
                btn._onTap = onTap;
                btn._stepDir = stepDir || 0;
                if (iconEl) btn.appendChild(iconEl);
                return btn;
            }

            const modeBtn = mkBtn('切换窄版/正常界面', 'mode', toggleNarrowMode, 0, null);
            const modeTxt = doc.createElement('span');
            modeTxt.className = 'btn-txt';
            modeTxt.textContent = '变\n窄';
            modeBtn.append(modeTxt, createSvgIcon([{ d: 'M5.6 3.2 10.6 8 5.6 12.8', sw: '1.9' }], 12, 'btn-sym'));

            const playBtn = mkBtn('开始/暂停 GPU 滚屏', 'play', toggleRun, 0, null);
            playBtn.append(
                createSvgIcon([{ d: 'M5.3 3.5a.9.9 0 0 1 1.38-.76l6.2 3.9a.9.9 0 0 1 0 1.52l-6.2 3.9A.9.9 0 0 1 5.3 11.3Z', fill: true }], 13, 'play-icon'),
                createSvgIcon([{ d: 'M5 3.6a1.1 1.1 0 0 1 1.1 1.1v6.6a1.1 1.1 0 1 1-2.2 0V4.7A1.1 1.1 0 0 1 5 3.6Zm6 0a1.1 1.1 0 0 1 1.1 1.1v6.6a1.1 1.1 0 1 1-2.2 0V4.7A1.1 1.1 0 0 1 11 3.6Z', fill: true }], 13, 'pause-icon')
            );

            const speedGroup = doc.createElement('div');
            speedGroup.className = 'speed-group';
            const plusBtn = mkBtn('加快速度（黄金步进，支持长按）', 'plus', () => updateSpeedByStep(1), 1, createSvgIcon([{ d: 'M8 3.5v9M3.5 8h9', sw: '1.85' }], 11));
            const speedLbl = doc.createElement('span');
            speedLbl.className = 'speed';
            speedLbl.textContent = String(speed);
            const minusBtn = mkBtn('减慢速度（黄金步进，支持长按）', 'minus', () => updateSpeedByStep(-1), -1, createSvgIcon([{ d: 'M3.8 8h8.4', sw: '1.85' }], 11));
            speedGroup.append(plusBtn, speedLbl, minusBtn);

            const resetSvg = createSvgIcon([
                { d: 'M5.1 11.2A4.2 4.2 0 1 0 4.4 5.8', sw: '1.75' },
                { d: 'M4.2 3.5 4.3 5.9 6.7 5.7', sw: '1.75' }
            ], 13);
            const resetBtn = mkBtn('重置速度为 50', 'reset', resetSpeed, 0, resetSvg);

            const foldBtn = mkBtn('收起并贴边隐藏', 'fold', () => setCollapsed(true), 0, null);
            const foldTxt = doc.createElement('span');
            foldTxt.className = 'btn-txt';
            foldTxt.textContent = '收\n起';
            foldBtn.append(foldTxt, createSvgIcon([
                { d: 'M4.2 3.6 8.8 8 4.2 12.4', sw: '1.85' },
                { d: 'M11.6 3.5v9', sw: '1.85' }
            ], 12, 'btn-sym'));

            const indicatorBox = doc.createElement('div');
            indicatorBox.className = 'indicator';
            indicatorBox.title = '状态灯：灰=待机，绿=GPU滚屏，黄=手动打断，紫=打字中，蓝=已到页底';
            const ledDot = doc.createElement('span');
            ledDot.className = 'led';
            const statusLbl = doc.createElement('span');
            statusLbl.className = 'status';
            statusLbl.textContent = '待机';
            indicatorBox.append(ledDot, statusLbl);

            contentWrap.append(dragHandle, modeBtn, playBtn, speedGroup, resetBtn, foldBtn, indicatorBox);
            bar.appendChild(contentWrap);
            shadow.append(styleEl, bar);

            function syncUiState() {
                const prevState = bar.dataset.state;
                const state = isTyping ? 'typing'
                    : (running && touchingPage) ? 'interrupted'
                    : running ? 'running'
                    : atBottom ? 'bottom' : 'standby';
                const labels = { typing: '打字', interrupted: '打断', running: 'GPU', bottom: '到底', standby: '待机' };
                bar.dataset.state = state;
                statusLbl.textContent = labels[state];
                if (prevState && prevState !== state) {
                    try {
                        ledDot.animate(
                            [{ transform: 'scale(1)' }, { transform: 'scale(1.48)' }, { transform: 'scale(1)' }],
                            { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
                        );
                    } catch {}
                }
            }

            function removeOpacityAnim(anim) {
                const idx = opacityAnims.indexOf(anim);
                if (idx !== -1) opacityAnims.splice(idx, 1);
            }

            function addOpacityAnim(anim) {
                if (anim) opacityAnims.push(anim);
                return anim;
            }

            function stopOpacityAnim() {
                while (opacityAnims.length > 0) {
                    const a = opacityAnims.pop();
                    try {
                        a.onfinish = null;
                        a.cancel();
                    } catch {}
                }
            }

            function enterIdle() {
                if (collapsed || dragging || hoveringBar || isIdle) return;
                isIdle = true;
                stopOpacityAnim();
                try {
                    const fadeAnim = addOpacityAnim(bar.animate(
                        [{ opacity: 1 }, { opacity: 0.56 }],
                        { duration: 1500, easing: 'ease', fill: 'forwards' }
                    ));
                    fadeAnim.onfinish = () => {
                        if (!isIdle || collapsed || dragging || hoveringBar) {
                            stopOpacityAnim();
                            return;
                        }
                        try {
                            addOpacityAnim(bar.animate(
                                [{ opacity: 0.56 }, { opacity: 0.72 }, { opacity: 0.56 }],
                                { duration: BREATHE_MS, easing: 'ease-in-out', iterations: Infinity }
                            ));
                            try { fadeAnim.cancel(); } catch {}
                            removeOpacityAnim(fadeAnim);
                        } catch {}
                    };
                } catch {}
            }

            function wakeBar(fadeDurationMs) {
                const dur = typeof fadeDurationMs === 'number' ? fadeDurationMs : 220;
                win.clearTimeout(idleTimer);

                if (isIdle) {
                    isIdle = false;
                    let curOpacity = 1;
                    try {
                        const val = parseFloat(win.getComputedStyle(bar).opacity);
                        if (Number.isFinite(val)) curOpacity = val;
                    } catch {}
                    stopOpacityAnim();
                    if (!collapsed && dur > 0 && curOpacity < 0.995) {
                        try {
                            const wakeAnim = addOpacityAnim(bar.animate(
                                [{ opacity: curOpacity }, { opacity: 1 }],
                                { duration: dur, easing: 'ease' }
                            ));
                            wakeAnim.onfinish = () => removeOpacityAnim(wakeAnim);
                        } catch {}
                    }
                }

                if (!collapsed && !dragging && !hoveringBar) {
                    idleTimer = win.setTimeout(enterIdle, IDLE_DELAY_MS);
                }
            }

            function clearHold() {
                win.clearTimeout(holdTimer);
                win.clearInterval(holdInterval);
                holdTimer = 0;
                holdInterval = 0;
            }

            function clearBtnPress() {
                clearHold();
                if (pressedBtn) {
                    const b = pressedBtn;
                    win.setTimeout(() => b.classList.remove('pressed'), 80);
                    pressedBtn = null;
                }
            }

            function startBtnPress(target) {
                clearBtnPress();
                if (collapsed || !target) return;
                let cur = target.nodeType === 3 ? target.parentNode : target;
                while (cur && cur !== bar && (!cur.classList || !cur.classList.contains('btn'))) {
                    cur = cur.parentNode;
                }
                const btn = (cur && cur.classList && cur.classList.contains('btn')) ? cur : null;
                if (!btn) return;
                pressedBtn = btn;
                btn.classList.add('pressed');
                const stepDir = btn._stepDir;
                if (stepDir) {
                    didHoldRepeat = false;
                    holdTimer = win.setTimeout(() => {
                        if (!moved && dragging && pressedBtn === btn) {
                            didHoldRepeat = true;
                            updateSpeedByStep(stepDir);
                            holdInterval = win.setInterval(() => {
                                if (!moved && dragging && pressedBtn === btn) {
                                    updateSpeedByStep(stepDir);
                                } else {
                                    clearHold();
                                }
                            }, 120);
                        }
                    }, 380);
                }
            }

            function getActiveBoxSize() {
                if (collapsed) return { w: COLLAPSED_W, h: COLLAPSED_H };
                if (narrow) return { w: NARROW_W, h: NARROW_H };
                return { w: NORMAL_W, h: NORMAL_H };
            }

            function applyCurrentPosition(save) {
                const sz = getActiveBoxSize();
                bar.classList.toggle('dock-left', dockLeft);
                bar.classList.toggle('narrow', narrow && !collapsed);

                let targetX;
                let targetY;
                if (collapsed) {
                    targetX = dockLeft ? 0 : Math.max(0, winW - sz.w);
                    targetY = prefY + (NORMAL_H - COLLAPSED_H) / 2;
                } else {
                    const safeOffset = Math.min(Math.max(4, edgeOffsetX), Math.max(4, winW - sz.w - 4));
                    targetX = dockLeft ? safeOffset : Math.max(4, winW - sz.w - safeOffset);
                    targetY = narrow ? (prefY + (NORMAL_H - NARROW_H) / 2) : prefY;
                }

                const bottomLimit = (keyboardLikelyOpen || isTyping) ? keyboardReservePx : 4;
                posX = targetX;
                posY = Math.min(Math.max(4, targetY), Math.max(4, winH - sz.h - bottomLimit));
                bar.style.transform = 'translate3d(' + Math.round(posX) + 'px,' + Math.round(posY) + 'px,0)';

                if (save) {
                    try {
                        win.localStorage.setItem(POS_KEY, JSON.stringify({
                            dockLeft,
                            edgeOffsetX: Math.round(edgeOffsetX),
                            prefY: Math.round(prefY),
                            narrow
                        }));
                    } catch {}
                }
            }

            function toggleNarrowMode() {
                const now = Date.now();
                if (collapsed || now - lastToggleAt < 180) return;
                lastToggleAt = now;
                const vp = getViewportSize();
                winW = vp.w;
                winH = vp.h;
                narrow = !narrow;
                applyCurrentPosition(true);
                wakeBar(220);
            }

            function setCollapsed(nextCollapsed) {
                const now = Date.now();
                if (collapsed === nextCollapsed || now - lastToggleAt < 180) return;
                lastToggleAt = now;

                const vp = getViewportSize();
                winW = vp.w;
                winH = vp.h;

                if (nextCollapsed) {
                    win.clearTimeout(idleTimer);
                    hoveringBar = false;
                    isIdle = false;
                    stopOpacityAnim();
                    collapsed = true;
                    bar.classList.add('collapsed');
                    applyCurrentPosition(false);
                } else {
                    collapsed = false;
                    bar.classList.remove('collapsed');
                    applyCurrentPosition(false);
                    wakeBar(220);
                }
            }

            function pulseSpeedLabel(dir) {
                if (speedPulseAnim) {
                    try { speedPulseAnim.cancel(); } catch {}
                    speedPulseAnim = null;
                }
                try {
                    const peakScale = narrow ? 1.18 : 1.24;
                    const nudgeY = dir > 0 ? -2.2 : (dir < 0 ? 2.2 : 0);
                    speedPulseAnim = speedLbl.animate(
                        [
                            { transform: 'translate3d(0,' + nudgeY + 'px,0) scale(' + peakScale + ')', color: '#bae6fd' },
                            { transform: 'translate3d(0,0,0) scale(1)', color: 'rgba(255, 255, 255, 0.95)' }
                        ],
                        { duration: 240, easing: 'cubic-bezier(0.22, 1.35, 0.36, 1)' }
                    );
                    speedPulseAnim.onfinish = () => { speedPulseAnim = null; };
                } catch {}
            }

            function calcNextSpeed(cur, dir) {
                if (dir > 0) {
                    if (cur < 50) return Math.min(50, cur + 5);
                    if (cur < 150) return Math.min(150, cur + 10);
                    return Math.min(300, cur + 25);
                }
                if (cur > 150) return Math.max(150, cur - 25);
                if (cur > 50) return Math.max(50, cur - 10);
                return Math.max(10, cur - 5);
            }

            function updateSpeedByStep(dir) {
                updateSpeed(calcNextSpeed(speed, dir), dir);
            }

            function resetSpeed() {
                if (resetSpinAnim) {
                    try { resetSpinAnim.cancel(); } catch {}
                    resetSpinAnim = null;
                }
                try {
                    resetSpinAnim = resetSvg.animate(
                        [{ rotate: '0deg' }, { rotate: '-360deg' }],
                        { duration: 420, easing: 'cubic-bezier(0.22, 1.22, 0.36, 1)' }
                    );
                    resetSpinAnim.onfinish = () => { resetSpinAnim = null; };
                } catch {}
                if (speed === DEFAULT_SPEED) {
                    pulseSpeedLabel(0);
                    return;
                }
                updateSpeed(DEFAULT_SPEED, 0);
            }

            function updateSpeed(next, dir) {
                const clamped = Math.max(10, Math.min(300, next));
                if (clamped === speed) return;
                const d = typeof dir === 'number' ? dir : (clamped > speed ? 1 : -1);
                speed = clamped;
                speedLbl.textContent = String(speed);
                pulseSpeedLabel(d);
                try {
                    win.localStorage.setItem(SPEED_KEY, String(speed));
                } catch {}
                if (running && !touchingPage && !isTyping && activeAnims.length > 0 && segSpeed > 0) {
                    const rate = speed / segSpeed;
                    for (let i = 0; i < activeAnims.length; i++) {
                        try {
                            if (typeof activeAnims[i].updatePlaybackRate === 'function') {
                                activeAnims[i].updatePlaybackRate(rate);
                            } else {
                                activeAnims[i].playbackRate = rate;
                            }
                        } catch {}
                    }
                }
            }

            function enterBottomState(withPulse) {
                atBottom = true;
                syncUiState();
                wakeBar(1000);
                if (withPulse && !isTyping) {
                    try {
                        indicatorBox.animate(
                            [{ transform: 'scale(1)' }, { transform: 'scale(1.14)' }, { transform: 'scale(1)' }],
                            { duration: 600, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
                        );
                    } catch {}
                }
            }

            function syncTypingState() {
                const typingNow = isEditableFocused();
                if (typingNow === isTyping) return;
                isTyping = typingNow;

                if (isTyping) {
                    if (running) stopRunning(false);
                    else win.clearTimeout(resumeTimer);
                    syncUiState();
                    refreshKeyboardReserve();
                    applyCurrentPosition(false);
                    wakeBar(220);
                } else {
                    if (atBottom && activeEl && !isAtBottom(activeEl)) atBottom = false;
                    syncUiState();
                    refreshKeyboardReserve();
                    applyCurrentPosition(false);
                }
            }

            function onFocusIn() {
                win.clearTimeout(focusCheckTimer);
                syncTypingState();
            }

            function onFocusOut() {
                win.clearTimeout(focusCheckTimer);
                focusCheckTimer = win.setTimeout(syncTypingState, 40);
            }

            function stopRunning(reachedBottom) {
                running = false;
                touchingPage = false;
                needSoftStart = false;
                win.clearTimeout(resumeTimer);
                stopChatObserver();
                settleGpuSegment(false);
                if (activeEl) {
                    setSmoothLock(activeEl, false);
                    if (reachedBottom) {
                        suppressScrollUntil = 0;
                        try { activeEl.dispatchEvent(new win.Event('scroll')); } catch {}
                    }
                }
                if (reachedBottom) {
                    enterBottomState(true);
                } else {
                    atBottom = false;
                    syncUiState();
                }
            }

            function toggleRun() {
                if (!running) {
                    if (isTyping && doc.activeElement && typeof doc.activeElement.blur === 'function') {
                        try { doc.activeElement.blur(); } catch {}
                        syncTypingState();
                    }
                    const el = findChatEl();
                    if (isAtBottom(el)) {
                        bindTargetEl(el);
                        enterBottomState(true);
                        return;
                    }
                    atBottom = false;
                    running = true;
                    touchingPage = false;
                    needSoftStart = true;
                    win.clearTimeout(resumeTimer);
                    syncUiState();
                    startGpuSegment();
                } else {
                    stopRunning(false);
                }
            }

            let dragging = false;
            let moved = false;
            let startX = 0;
            let startY = 0;
            let origX = 0;
            let origY = 0;
            let lastTouchAt = 0;

            function beginDrag(x, y, target) {
                dragging = true;
                moved = false;
                startX = x;
                startY = y;
                origX = posX;
                origY = posY;
                const vp = getViewportSize();
                winW = vp.w;
                winH = vp.h;
                wakeBar(220);
                startBtnPress(target);
            }

            function moveDrag(x, y, e) {
                if (!dragging) return;
                const dx = x - startX;
                const dy = y - startY;
                if (!moved && (dx * dx + dy * dy) > 20) {
                    moved = true;
                    bar.classList.add('dragging');
                    clearBtnPress();
                }
                if (moved) {
                    if (e.cancelable) e.preventDefault();
                    const bottomLimit = (keyboardLikelyOpen || isTyping) ? keyboardReservePx : 4;
                    const sz = getActiveBoxSize();
                    if (collapsed) {
                        dockLeft = x < (winW / 2);
                        const clampedCollapsedY = Math.min(Math.max(4, origY + dy), Math.max(4, winH - sz.h - bottomLimit));
                        prefY = clampedCollapsedY - (NORMAL_H - COLLAPSED_H) / 2;
                        applyCurrentPosition(false);
                    } else {
                        const clampedX = Math.min(Math.max(4, origX + dx), Math.max(4, winW - sz.w - 4));
                        const clampedY = Math.min(Math.max(4, origY + dy), Math.max(4, winH - sz.h - bottomLimit));
                        dockLeft = (clampedX + sz.w / 2) < (winW / 2);
                        edgeOffsetX = dockLeft ? clampedX : Math.max(4, winW - sz.w - clampedX);
                        prefY = narrow ? (clampedY - (NORMAL_H - NARROW_H) / 2) : clampedY;
                        applyCurrentPosition(false);
                    }
                }
            }

            function finishPressInteraction(allowTap) {
                if (!dragging) return;
                const wasMoved = moved;
                const wasCollapsed = collapsed;
                const wasHoldRepeat = didHoldRepeat;
                const tappedBtn = pressedBtn;

                dragging = false;
                bar.classList.remove('dragging');
                clearBtnPress();
                didHoldRepeat = false;

                if (wasMoved) {
                    if (!wasCollapsed && edgeOffsetX < 14) edgeOffsetX = 6;
                    applyCurrentPosition(true);
                } else if (allowTap) {
                    if (wasCollapsed) setCollapsed(false);
                    else if (tappedBtn && !wasHoldRepeat && typeof tappedBtn._onTap === 'function') tappedBtn._onTap();
                }
                wakeBar(220);
            }

            function onMouseMove(e) {
                moveDrag(e.clientX, e.clientY, e);
            }

            function onMouseUp() {
                doc.removeEventListener('mousemove', onMouseMove);
                doc.removeEventListener('mouseup', onMouseUp);
                finishPressInteraction(true);
            }

            on(bar, 'touchstart', (e) => {
                e.stopPropagation();
                if (e.cancelable) e.preventDefault();
                lastTouchAt = Date.now();
                const t = e.touches && e.touches[0];
                if (t) beginDrag(t.clientX, t.clientY, e.target);
            }, { passive: false });

            on(bar, 'touchmove', (e) => {
                e.stopPropagation();
                if (e.cancelable) e.preventDefault();
                const t = e.touches && e.touches[0];
                if (t) moveDrag(t.clientX, t.clientY, e);
            }, { passive: false });

            on(bar, 'touchend', (e) => {
                e.stopPropagation();
                if (e.cancelable) e.preventDefault();
                finishPressInteraction(true);
            }, { passive: false });

            on(bar, 'touchcancel', (e) => {
                e.stopPropagation();
                finishPressInteraction(false);
            }, { passive: true });

            on(bar, 'mousedown', (e) => {
                e.stopPropagation();
                if (Date.now() - lastTouchAt < 600 || e.button !== 0) return;
                if (e.cancelable) e.preventDefault();
                beginDrag(e.clientX, e.clientY, e.target);
                doc.addEventListener('mousemove', onMouseMove);
                doc.addEventListener('mouseup', onMouseUp);
            });

            on(bar, 'mouseenter', () => {
                if (Date.now() - lastTouchAt > 600) {
                    hoveringBar = true;
                    wakeBar(220);
                }
            });

            on(bar, 'mouseleave', () => {
                hoveringBar = false;
                wakeBar(220);
            });

            function onPageTouchStart(e) {
                if (!running || e.target === shadowHost) return;
                win.clearTimeout(resumeTimer);
                settleGpuSegment(false);
                if (isEditableEl(e.target)) return;
                if (!touchingPage) {
                    touchingPage = true;
                    syncUiState();
                }
            }

            function onPageTouchEnd(e) {
                if (!running || e.target === shadowHost) return;
                scheduleResume();
            }

            function onPageWheel(e) {
                if (!running || e.target === shadowHost) return;
                const wasTouching = touchingPage;
                touchingPage = true;
                settleGpuSegment(false);
                if (!wasTouching) syncUiState();
                scheduleResume();
            }

            function onResize() {
                const vp = getViewportSize();
                const prevW = lastVpW;
                const prevH = lastVpH;
                lastVpW = vp.w;
                lastVpH = vp.h;
                winW = vp.w;
                winH = vp.h;

                win.clearTimeout(keyboardCheckTimer);
                if (Math.abs(vp.w - prevW) > 40) {
                    maxViewportH = vp.h;
                    keyboardLikelyOpen = false;
                } else {
                    if (vp.h > maxViewportH) maxViewportH = vp.h;
                    if (vp.h < maxViewportH - 120) {
                        keyboardLikelyOpen = true;
                        keyboardCheckTimer = win.setTimeout(() => {
                            if (keyboardLikelyOpen || isTyping) {
                                refreshKeyboardReserve();
                                applyCurrentPosition(false);
                            }
                        }, 120);
                    } else if (keyboardLikelyOpen && (vp.h >= maxViewportH - 80 || vp.h - prevH > 110)) {
                        keyboardLikelyOpen = false;
                        if (isEditableFocused() && doc.activeElement && typeof doc.activeElement.blur === 'function') {
                            try { doc.activeElement.blur(); } catch {}
                            win.clearTimeout(focusCheckTimer);
                            syncTypingState();
                        }
                    }
                }

                refreshKeyboardReserve();
                applyCurrentPosition(false);
            }

            function onVisibilityChange() {
                if (doc.hidden) {
                    win.clearTimeout(idleTimer);
                    isIdle = false;
                    stopOpacityAnim();
                    if (running) settleGpuSegment(false);
                } else {
                    touchingPage = false;
                    wakeBar(220);
                    syncTypingState();
                    syncUiState();
                    if (running && !isTyping) {
                        needSoftStart = true;
                        startGpuSegment();
                    }
                }
            }

            const initVp = getViewportSize();
            winW = initVp.w;
            winH = initVp.h;
            lastVpW = winW;
            lastVpH = winH;
            maxViewportH = winH;
            try {
                const rawPos = win.localStorage.getItem(POS_KEY);
                if (rawPos) {
                    const p = JSON.parse(rawPos);
                    if (typeof p.dockLeft === 'boolean') dockLeft = p.dockLeft;
                    if (typeof p.edgeOffsetX === 'number') edgeOffsetX = Math.max(4, p.edgeOffsetX);
                    if (typeof p.prefY === 'number' && Number.isFinite(p.prefY)) prefY = p.prefY;
                    if (typeof p.narrow === 'boolean') narrow = p.narrow;
                }
            } catch {}

            applyCurrentPosition(false);
            doc.documentElement.appendChild(shadowHost);
            syncTypingState();

            try {
                const slideFrom = dockLeft ? '-12px' : '12px';
                const introAnim = addOpacityAnim(bar.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' }));
                introAnim.onfinish = () => removeOpacityAnim(introAnim);
                contentWrap.animate(
                    [{ transform: 'translate3d(' + slideFrom + ', 0, 0) scale(0.92)' }, { transform: 'translate3d(0, 0, 0) scale(1)' }],
                    { duration: 380, easing: 'cubic-bezier(0.22, 1.22, 0.36, 1)' }
                );
            } catch {}
            idleTimer = win.setTimeout(enterIdle, IDLE_DELAY_MS);

            on(win, 'scroll', onCaptureScroll, { capture: true, passive: true });
            on(win, 'touchstart', onPageTouchStart, { capture: true, passive: true });
            on(win, 'touchend', onPageTouchEnd, { capture: true, passive: true });
            on(win, 'touchcancel', onPageTouchEnd, { capture: true, passive: true });
            on(win, 'wheel', onPageWheel, { capture: true, passive: true });
            on(win, 'focusin', onFocusIn, { capture: true, passive: true });
            on(win, 'focusout', onFocusOut, { capture: true, passive: true });
            on(doc, 'visibilitychange', onVisibilityChange);
            on(win, 'resize', onResize);
            if (win.visualViewport) {
                on(win.visualViewport, 'resize', onResize);
            }

            function cleanup() {
                running = false;
                stopChatObserver();
                stopOpacityAnim();
                if (speedPulseAnim) try { speedPulseAnim.cancel(); } catch {}
                if (resetSpinAnim) try { resetSpinAnim.cancel(); } catch {}
                win.clearTimeout(resumeTimer);
                win.clearTimeout(idleTimer);
                win.clearTimeout(focusCheckTimer);
                win.clearTimeout(keyboardCheckTimer);
                clearBtnPress();
                settleGpuSegment(false);
                if (activeEl) setSmoothLock(activeEl, false);
                for (let i = 0; i < unsubs.length; i++) {
                    const u = unsubs[i];
                    u[0].removeEventListener(u[1], u[2], u[3]);
                }
                unsubs.length = 0;
                doc.removeEventListener('mousemove', onMouseMove);
                doc.removeEventListener('mouseup', onMouseUp);
                shadowHost.remove();
                if (win.__stAutoScrollCleanup === cleanup) {
                    delete win.__stAutoScrollCleanup;
                }
            }

            win.__stAutoScrollCleanup = cleanup;
        } catch (err) {
            console.error('[自动滑屏]', err);
        }
    }

    try {
        const scriptEl = hostDoc.createElement('script');
        scriptEl.textContent = '(' + initInHost.toString() + ')(window, document);';
        (hostDoc.head || hostDoc.documentElement).appendChild(scriptEl);
        scriptEl.remove();
    } catch {
        initInHost(hostWin, hostDoc);
    }

    window.addEventListener('pagehide', () => {
        if (typeof hostWin.__stAutoScrollCleanup === 'function') {
            hostWin.__stAutoScrollCleanup();
        }
    });
})();