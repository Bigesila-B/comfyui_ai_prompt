const PROPERTY = "ai_prompt_layout";

export function installLayout(node, definitions) {
    if (!document.querySelector("link[data-ai-prompt-style]")) {
        const sheet = document.createElement("link");
        sheet.rel = "stylesheet";
        sheet.href = new URL("./ai_prompt.css", import.meta.url).href;
        sheet.dataset.aiPromptStyle = "true";
        document.head.append(sheet);
    }
    const panels = [];
    const root = document.createElement("div");
    root.className = "ai-prompt-workspace";
    root.style.cssText = "display:flex;flex-direction:column;gap:8px;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;";
    let changing = false;
    let measuring = false;
    let stopDrag = null;
    let frame = null;
    let chromeHeight = null;
    let ready = false;
    const gapHeight = () => Math.max(0, panels.length - 1) * 8;
    const totalHeight = () => panels.reduce((sum, panel) => sum + panel.height, gapHeight());
    const minimumHeight = () => panels.reduce((sum, panel) => sum + panel.minimum, gapHeight());
    const scale = () => root.offsetWidth ? root.getBoundingClientRect().width / root.offsetWidth : 1;
    const readOnly = () => node.graph?.list_of_graphcanvas?.some((canvas) => canvas.read_only);
    const redraw = () => node.setDirtyCanvas?.(true, true);
    const remember = () => {
        node.properties ??= {};
        node.properties[PROPERTY] = Object.fromEntries(panels.map(panel => [panel.name, panel.height]));
    };
    const apply = () => {
        root.style.minHeight = `${minimumHeight()}px`;
        for (const panel of panels) {
            panel.element.style.flex = panel.fixed ? `0 0 ${panel.minimum}px`
                : `${Math.max(0, panel.height - panel.minimum)} 1 ${panel.minimum}px`;
            panel.element.style.minHeight = `${panel.minimum}px`;
        }
    };
    const sync = () => {
        if (frame != null || changing) return;
        const zoom = scale() || 1;
        if (!root.isConnected || root.getBoundingClientRect().height === 0) return;
        chromeHeight = node.size[1] - root.getBoundingClientRect().height / zoom;
        for (const panel of panels) {
            const height = panel.element.getBoundingClientRect().height / zoom;
            if (panel.fixed) panel.height = panel.minimum;
            else if (height >= panel.minimum - 1) panel.height = Math.max(panel.minimum, height);
        }
        remember();
    };
    const scheduleSync = () => {
        if (frame != null) return;
        frame = requestAnimationFrame(() => { frame = null; sync(); });
    };
    const resizeBy = (delta) => {
        changing = true;
        try { node.setSize([node.size[0], node.size[1] + delta]); }
        finally { changing = false; }
        apply();
        remember();
        redraw();
        scheduleSync();
    };
    const adjust = (panel, height) => {
        if (readOnly()) return;
        sync();
        node.graph?.beforeChange?.();
        const next = Math.max(panel.minimum, height);
        const delta = next - panel.height;
        panel.height = next;
        resizeBy(delta);
        node.graph?.afterChange?.();
    };
    const makeHandle = (panel) => {
        const handle = document.createElement("input");
        handle.type = "range";
        handle.value = "50";
        handle.className = "ai-prompt-resize-handle";
        handle.setAttribute("role", "separator");
        handle.setAttribute("aria-orientation", "horizontal");
        handle.setAttribute("aria-label", `调整${panel.label}高度`);
        handle.title = "上下拖动调整高度；双击恢复；方向键微调";
        handle.onpointerdown = event => {
            if (event.button !== 0 || readOnly()) return;
            event.preventDefault();
            event.stopPropagation();
            stopDrag?.();
            sync();
            const startY = event.clientY;
            const startHeight = panel.height;
            const startNodeHeight = node.size[1];
            const zoom = scale() || 1;
            node.graph?.beforeChange?.();
            handle.setPointerCapture(event.pointerId);
            const move = next => {
                if (next.pointerId !== event.pointerId) return;
                next.preventDefault();
                const height = Math.max(panel.minimum, startHeight + (next.clientY - startY) / zoom);
                panel.height = height;
                resizeBy(startNodeHeight + height - startHeight - node.size[1]);
            };
            const finish = next => {
                if (next && next.pointerId !== event.pointerId) return;
                handle.removeEventListener("pointermove", move);
                handle.removeEventListener("pointerup", finish);
                handle.removeEventListener("pointercancel", finish);
                handle.removeEventListener("lostpointercapture", finish);
                if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
                stopDrag = null;
                sync();
                node.graph?.afterChange?.();
            };
            stopDrag = finish;
            handle.addEventListener("pointermove", move);
            handle.addEventListener("pointerup", finish);
            handle.addEventListener("pointercancel", finish);
            handle.addEventListener("lostpointercapture", finish);
        };
        handle.ondblclick = event => {
            event.preventDefault();
            event.stopPropagation();
            adjust(panel, panel.initial);
        };
        handle.onkeydown = event => {
            if (!["ArrowUp", "ArrowDown", "Home"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            const step = event.shiftKey ? 40 : 10;
            sync();
            adjust(panel, event.key === "Home" ? panel.initial
                : panel.height + (event.key === "ArrowUp" ? -step : step));
        };
        handle.onclick = event => event.stopPropagation();
        return handle;
    };

    for (const definition of definitions) {
        const panel = { ...definition, height: definition.initial };
        if (definition.text) {
            const original = node.widgets.find(widget => widget.name === definition.name);
            const element = document.createElement("label");
            element.className = "ai-prompt-text-panel";
            const caption = document.createElement("span");
            caption.textContent = definition.label;
            caption.className = "ai-prompt-caption";
            const input = document.createElement("textarea");
            input.value = original.value ?? "";
            input.setAttribute("aria-label", definition.label);
            input.addEventListener("input", () => {
                original.value = input.value;
                original.callback?.(original.value);
                node.graph?.change?.();
                redraw();
            });
            panel.refresh = () => {
                const linked = !!definition.connected?.();
                const value = linked ? "使用已连接的提示词模板；断开连接后可在此手动编辑。" : original.value ?? "";
                input.readOnly = linked;
                caption.textContent = linked ? `${definition.label}（已连接模板）` : definition.label;
                if (input.value !== value) input.value = value;
            };
            original.type = "hidden";
            original.hidden = true;
            original.computeSize = () => [0, -4];
            original.computeLayoutSize = () => ({ minWidth: 0, minHeight: 0, maxHeight: 0 });
            if (original.inputEl?.style) original.inputEl.style.display = "none";
            element.append(caption, input);
            if (definition.message) element.append(definition.message);
            panel.element = element;
        }
        if (!definition.fixed) panel.element.append(makeHandle(panel));
        panels.push(panel);
        root.append(panel.element);
    }

    const workspace = node.addDOMWidget("ai_prompt_workspace", "ai-prompt-workspace", root, {
        serialize: false,
        hideOnZoom: false,
        getHeight: () => totalHeight() + 20,
        getMinHeight: () => minimumHeight() + 20,
        onDraw: () => { for (const panel of panels) panel.refresh?.(); },
    });
    workspace.serialize = false;
    workspace.computeSize = width => [width ?? node.size[0], (measuring ? minimumHeight() : totalHeight()) + 16];
    const buttonIndex = node.widgets.findIndex(widget => widget.type === "button");
    node.widgets.splice(node.widgets.indexOf(workspace), 1);
    node.widgets.splice(buttonIndex < 0 ? node.widgets.length : buttonIndex, 0, workspace);
    const originalComputeSize = node.computeSize;
    node.computeSize = function (...args) {
        measuring = true;
        try { return originalComputeSize.apply(this, args); }
        finally { measuring = false; }
    };
    const originalResize = node.onResize;
    node.onResize = function (size) {
        originalResize?.apply(this, arguments);
        if (changing || !ready) return;
        size[0] = Math.max(320, size[0]);
        size[1] = Math.max(node.computeSize()[1], (chromeHeight ?? 0) + minimumHeight(), size[1]);
        const available = Math.max(minimumHeight(), size[1]
            - (chromeHeight ?? node.computeSize()[1] - minimumHeight()));
        const extra = available - minimumHeight();
        const flexible = panels.filter(panel => !panel.fixed);
        const weight = flexible.reduce((sum, panel) => sum + Math.max(0, panel.height - panel.minimum), 0);
        for (const panel of panels) {
            panel.height = panel.minimum + (panel.fixed ? 0 : extra
                * (weight ? Math.max(0, panel.height - panel.minimum) / weight : 1 / flexible.length));
        }
        apply();
        scheduleSync();
        redraw();
    };
    const reset = () => {
        if (readOnly()) return;
        sync();
        const before = totalHeight();
        for (const panel of panels) panel.height = panel.initial;
        resizeBy(totalHeight() - before);
    };
    const resetButton = node.addWidget("button", "恢复默认布局", null, () => {
        node.graph?.beforeChange?.();
        reset();
        node.graph?.afterChange?.();
    });
    resetButton.serialize = false;
    resetButton.options ??= {};
    resetButton.options.serialize = false;

    const originalConfigure = node.onConfigure;
    node.onConfigure = function () {
        originalConfigure?.apply(this, arguments);
        const saved = this.properties?.[PROPERTY];
        for (const panel of panels) {
            const height = saved?.[panel.name];
            panel.height = typeof height === "number" && Number.isFinite(height)
                ? Math.max(panel.minimum, height) : panel.initial;
            panel.refresh?.();
        }
        apply();
        scheduleSync();
    };
    const originalConnectionsChange = node.onConnectionsChange;
    node.onConnectionsChange = function () {
        originalConnectionsChange?.apply(this, arguments);
        for (const panel of panels) panel.refresh?.();
    };
    const originalSerialize = node.onSerialize;
    node.onSerialize = function (info) {
        sync();
        remember();
        info.properties ??= {};
        info.properties[PROPERTY] = { ...node.properties[PROPERTY] };
        originalSerialize?.apply(this, arguments);
    };
    const observer = new ResizeObserver(scheduleSync);
    observer.observe(root);
    const originalRemoved = node.onRemoved;
    node.onRemoved = function () {
        stopDrag?.();
        observer.disconnect();
        if (frame != null) cancelAnimationFrame(frame);
        originalRemoved?.apply(this, arguments);
    };
    apply();
    const minSize = node.computeSize();
    changing = true;
    node.setSize([node.size[0], minSize[1] + totalHeight() - minimumHeight()]);
    changing = false;
    ready = true;
    remember();
    scheduleSync();
    return { reset, refresh: () => { for (const panel of panels) panel.refresh?.(); } };
}

