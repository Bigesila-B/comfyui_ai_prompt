import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { installLayout } from "./layout.js";

const widgetValue = (node, name) => node?.widgets?.find((widget) => widget.name === name)?.value
    ?? node?.inputs?.find((input) => input.name === name || input.widget?.name === name)?._widget?.value;
const graphLink = (graph, linkId) => {
    const links = graph?.links;
    if (linkId == null || !links) return null;
    return graph.getLink?.(linkId)
        ?? (typeof links.get === "function" ? links.get(linkId) : links[linkId])
        ?? null;
};
const connectedNode = (node, inputName) => {
    const graph = node.graph ?? app.graph;
    const input = node.inputs?.find((item) => item.name === inputName);
    const link = graphLink(graph, input?.link);
    const originId = link?.origin_id ?? link?.originId;
    return originId == null ? null : graph?.getNodeById(originId);
};
const connectedWidgetValue = (node, inputName, widgetName) => {
    const source = connectedNode(node, inputName);
    return source ? widgetValue(source, widgetName) : undefined;
};
const ensureTemplateInput = (node) => {
    const input = node.inputs?.find(item => item.name === "system_template")
        ?? node.addInput("system_template", "STRING");
    // This port must stay visible independently of the custom text editor.
    delete input.widget;
    input.label = "系统提示词模板";
};
const labels = {
    provider: "接口类型", url: "模型地址", api_key: "密钥", model: "模型 ID",
    system_template: "系统提示词", question: "向大模型提问", result: "生成结果（可修改）",
    encode_clip: "CLIP 编码",
    direct_mode: "运行时重新生成",
};
const tooltips = {
    encode_clip: "开启后，会使用连接到 clip 输入端的 CLIP 模型，把最终 result 文本编码为 CONDITIONING，并从 conditioning 输出端提供给 KSampler 的 positive 或 negative。若未连接 CLIP，开启后运行会报错。关闭时仍会正常输出 response 文本，但 conditioning 不会包含可用条件。",
    direct_mode: "开启后，每次运行 ComfyUI 工作流都会重新请求语言模型，并用新响应继续执行，即使 result 已有内容。关闭时优先复用可编辑的 result；只有 result 为空时才请求模型。需要先审查或手动修改提示词时建议关闭。",
};

const parseImages = (value) => {
    try {
        const images = JSON.parse(value || "[]");
        return Array.isArray(images) ? images : [];
    } catch {
        return [];
    }
};

const fetchWithTimeout = async (url, options, timeout = 130000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        return await api.fetchApi(url, {...options, signal: controller.signal});
    } catch (error) {
        if (error.name === "AbortError") throw new Error("请求超时：请检查模型服务是否正常运行，或缩小图片后重试");
        throw error;
    } finally {
        clearTimeout(timer);
    }
};

const previewUrl = (path) => {
    if (path.startsWith("data:image/")) return path;
    const cleanPath = path.replace(/ \[(input|output|temp)\]$/, "");
    const slash = cleanPath.lastIndexOf("/");
    const params = new URLSearchParams({
        filename: slash >= 0 ? cleanPath.slice(slash + 1) : cleanPath,
        subfolder: slash >= 0 ? cleanPath.slice(0, slash) : "",
        type: "input",
    });
    return api.apiURL(`/view?${params}`);
};

const removeLegacyVisionWidget = (node) => {
    let index = node.widgets?.findIndex((widget) => widget.name === "vision") ?? -1;
    while (index >= 0) {
        const widget = node.widgets[index];
        widget.onRemove?.();
        widget.inputEl?.remove();
        node.widgets.splice(index, 1);
        index = node.widgets.findIndex((item) => item.name === "vision");
    }
};

const hideWidget = (widget) => {
    if (!widget || widget.hidden) return;
    widget.origType = widget.type;
    widget.origComputeSize = widget.computeSize;
    widget.type = "hidden";
    widget.computeSize = () => [0, -4];
    widget.computeLayoutSize = () => ({ minWidth: 0, minHeight: 0, maxHeight: 0 });
    widget.serializeValue = async () => widget.value;
    widget.hidden = true;
    if (widget.inputEl?.style) widget.inputEl.style.display = "none";
};

app.registerExtension({
    name: "ai-prompt.controls",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name === "AIPromptTemplate") {
            const originalTemplateCreated = nodeType.prototype.onNodeCreated;
            nodeType.prototype.onNodeCreated = function () {
                originalTemplateCreated?.apply(this, arguments);
                const noteWidget = this.widgets?.find((widget) => widget.name === "note");
                const templateWidget = this.widgets?.find((widget) => widget.name === "template");
                if (noteWidget) noteWidget.label = "备注";
                if (templateWidget) templateWidget.label = "系统提示词模板";
                this.setSize([Math.max(this.size[0], 400), this.size[1]]);
                installLayout(this, [
                    { name: "template", label: "系统提示词模板", text: true, minimum: 100, initial: 240 },
                ]);
            };
            return;
        }
        if (nodeData.name !== "AIChatPrompt") return;

        const originalCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            originalCreated?.apply(this, arguments);
            removeLegacyVisionWidget(this);
            ensureTemplateInput(this);

            for (const widget of this.widgets || []) {
                if (labels[widget.name]) widget.label = labels[widget.name];
                if (tooltips[widget.name]) widget.tooltip = tooltips[widget.name];
            }
            const resultWidget = this.widgets?.find((widget) => widget.name === "result");
            const imagesWidget = this.widgets?.find((widget) => widget.name === "images");
            hideWidget(imagesWidget);
            const uploadPanel = document.createElement("div");
            uploadPanel.className = "ai-prompt-images";
            const toolbar = document.createElement("div");
            toolbar.className = "ai-prompt-images-toolbar";
            const status = document.createElement("span");
            status.className = "ai-prompt-image-status";
            const addButton = document.createElement("button");
            addButton.type = "button";
            addButton.textContent = "添加图片";
            const clearButton = document.createElement("button");
            clearButton.type = "button";
            clearButton.textContent = "清空";
            const fileInput = document.createElement("input");
            fileInput.type = "file";
            fileInput.accept = "image/*";
            fileInput.multiple = true;
            fileInput.style.display = "none";
            const previews = document.createElement("div");
            previews.className = "ai-prompt-previews";
            toolbar.append(status, addButton, clearButton);
            uploadPanel.append(toolbar, previews, fileInput);

            const renderImages = () => {
                const images = parseImages(imagesWidget?.value);
                status.textContent = images.length ? `参考图片 · ${images.length} 张` : "参考图片";
                previews.replaceChildren();
                for (const [index, path] of images.entries()) {
                    const thumbnail = document.createElement("div");
                    thumbnail.className = "ai-prompt-thumbnail";
                    const image = document.createElement("img");
                    image.src = previewUrl(path);
                    image.title = path;
                    image.alt = `参考图片 ${index + 1}`;
                    const remove = document.createElement("button");
                    remove.type = "button";
                    remove.className = "ai-prompt-remove-image";
                    remove.textContent = "×";
                    remove.title = "删除这张参考图片";
                    remove.setAttribute("aria-label", `删除第 ${index + 1} 张参考图片`);
                    remove.onpointerdown = event => event.stopPropagation();
                    remove.onclick = event => {
                        event.preventDefault();
                        event.stopPropagation();
                        const remaining = parseImages(imagesWidget?.value);
                        remaining.splice(index, 1);
                        this.graph?.beforeChange?.();
                        setImages(remaining);
                        this.graph?.afterChange?.();
                    };
                    thumbnail.append(image, remove);
                    previews.append(thumbnail);
                }
            };
            const setImages = (images) => {
                if (!imagesWidget) return;
                const oldValue = imagesWidget.value;
                imagesWidget.value = JSON.stringify(images);
                imagesWidget.callback?.(imagesWidget.value);
                this.onWidgetChanged?.(imagesWidget.name, imagesWidget.value, oldValue, imagesWidget);
                renderImages();
                this.setDirtyCanvas(true, true);
            };
            const processFiles = async (fileList) => {
                const files = Array.from(fileList || []).filter((file) => file.type.startsWith("image/"));
                if (!files.length) {
                    status.textContent = "没有检测到可用图片";
                    return;
                }
                addButton.disabled = true;
                try {
                    const prepared = [];
                    for (let index = 0; index < files.length; index += 1) {
                        status.textContent = `正在处理图片 ${index + 1}/${files.length}...`;
                        const form = new FormData();
                        form.append("image", files[index], files[index].name);
                        form.append("type", "input");
                        form.append("overwrite", "false");
                        const response = await fetchWithTimeout("/upload/image", {
                            method: "POST",
                            body: form,
                        });
                        const uploaded = await response.json();
                        if (!response.ok || !uploaded.name) {
                            throw new Error(uploaded.error || `图片上传失败：HTTP ${response.status}`);
                        }
                        const path = uploaded.subfolder
                            ? `${uploaded.subfolder}/${uploaded.name}`
                            : uploaded.name;
                        prepared.push(`${path} [${uploaded.type || "input"}]`);
                    }
                    setImages([...parseImages(imagesWidget?.value), ...prepared]);
                } catch (error) {
                    status.textContent = `图片处理失败：${error.message}`;
                } finally {
                    addButton.disabled = false;
                }
            };
            fileInput.onchange = () => {
                processFiles(fileInput.files);
                fileInput.value = "";
            };
            for (const element of [addButton, clearButton]) {
                element.onpointerdown = (event) => event.stopPropagation();
            }
            addButton.onclick = (event) => {
                event.preventDefault();
                event.stopPropagation();
                fileInput.click();
            };
            uploadPanel.ondragover = (event) => {
                event.preventDefault();
                event.stopPropagation();
                previews.style.borderColor = "#8ab4f8";
                previews.style.background = "rgba(138,180,248,.12)";
                status.textContent = "松开鼠标即可添加图片";
            };
            uploadPanel.ondragleave = (event) => {
                event.preventDefault();
                previews.style.borderColor = "";
                previews.style.background = "transparent";
                renderImages();
            };
            uploadPanel.ondrop = (event) => {
                event.preventDefault();
                event.stopPropagation();
                previews.style.borderColor = "";
                previews.style.background = "transparent";
                processFiles(event.dataTransfer?.files);
            };
            clearButton.onclick = (event) => {
                event.preventDefault();
                event.stopPropagation();
                setImages([]);
            };
            for (const type of ["mousedown", "mouseup", "click", "auxclick", "dblclick"]) {
                uploadPanel.addEventListener(type, (event) => event.stopPropagation());
            }
            uploadPanel.addEventListener("dblclick", (event) => event.preventDefault());
            renderImages();

            const originalConfigure = this.onConfigure;
            this.onConfigure = function () {
                originalConfigure?.apply(this, arguments);
                ensureTemplateInput(this);
                queueMicrotask(() => {
                    for (const widget of this.widgets || []) {
                        if (labels[widget.name]) widget.label = labels[widget.name];
                    }
                    removeLegacyVisionWidget(this);
                    hideWidget(this.widgets?.find((widget) => widget.name === "images"));
                    renderImages();
                    this.setDirtyCanvas(true, true);
                });
            };

            const executionControls = document.createElement("div");
            executionControls.className = "ai-prompt-execution-controls";
            const switches = [];
            for (const name of ["encode_clip", "direct_mode"]) {
                const widget = this.widgets.find(item => item.name === name);
                const label = document.createElement("label");
                label.title = tooltips[name];
                const text = document.createElement("span");
                text.textContent = labels[name];
                const input = document.createElement("input");
                input.type = "checkbox";
                input.setAttribute("role", "switch");
                input.setAttribute("aria-label", labels[name]);
                input.checked = !!widget.value;
                input.onchange = () => {
                    this.graph?.beforeChange?.();
                    widget.value = input.checked;
                    widget.callback?.(widget.value);
                    this.graph?.afterChange?.();
                };
                label.append(text, input);
                executionControls.append(label);
                hideWidget(widget);
                switches.push({ input, widget });
            }

            const generationError = document.createElement("div");
            generationError.className = "ai-prompt-generation-error";
            generationError.setAttribute("role", "alert");
            generationError.hidden = true;
            let generating = false;
            const generateButton = this.addWidget("button", "生成提示词", null, async () => {
                if (generating) return;
                generating = true;
                generateButton.disabled = true;
                generationError.hidden = true;
                generateButton.name = "正在生成...";
                try {
                    const imageSource = connectedNode(this, "image");
                    const connectedImage = widgetValue(imageSource, "image");
                    if (imageSource && !connectedImage) {
                        throw new Error("图片输入来自上游处理节点，请运行工作流以读取处理后的图片，或直接在本节点上传参考图。");
                    }
                    const images = parseImages(imagesWidget?.value);
                    if (connectedImage && !images.includes(connectedImage)) images.unshift(connectedImage);
                    const response = await fetchWithTimeout("/ai-prompt/chat", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            provider: widgetValue(this, "provider"),
                            url: widgetValue(this, "url"),
                            api_key: widgetValue(this, "api_key"),
                            model: widgetValue(this, "model"),
                            system_template: connectedWidgetValue(this, "system_template", "template")
                                ?? widgetValue(this, "system_template")
                                ?? "",
                            question: widgetValue(this, "question") || "",
                            images,
                        }),
                    });
                    const data = await response.json();
                    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
                    if (resultWidget) resultWidget.value = data.response;
                } catch (error) {
                    generationError.textContent = error.message;
                    generationError.hidden = false;
                } finally {
                    generating = false;
                    generateButton.disabled = false;
                    generateButton.name = "生成提示词";
                    layout.refresh();
                    this.setDirtyCanvas(true, true);
                }
            });
            generateButton.serialize = false;
            generateButton.computeSize = (width) => [width, 32];
            this.setSize([Math.max(this.size[0], 460), this.size[1]]);
            const layout = installLayout(this, [
                {
                    name: "system_template", label: "系统提示词", text: true, minimum: 90, initial: 110,
                    connected: () => this.inputs?.some(input => input.name === "system_template" && input.link != null),
                },
                { name: "question", label: "向大模型提问", text: true, minimum: 90, initial: 110 },
                { name: "result", label: "生成结果（可修改）", text: true, message: generationError, minimum: 110, initial: 180 },
                {
                    name: "execution_controls", element: executionControls, fixed: true, minimum: 52, initial: 52,
                    refresh: () => { for (const { input, widget } of switches) input.checked = !!widget.value; },
                },
                { name: "image_uploads", label: "图片区域", element: uploadPanel, minimum: 100, initial: 130 },
            ]);
        };
    },
});

