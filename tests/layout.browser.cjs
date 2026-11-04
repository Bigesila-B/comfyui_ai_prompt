const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const base = process.env.COMFYUI_URL || 'http://127.0.0.1:8188';
const vue = process.env.LAYOUT_RENDERER !== 'canvas';
const output = process.env.LAYOUT_TEST_OUTPUT || require('node:os').tmpdir();
fs.mkdirSync(output, { recursive:true });
let testBrowser;

(async () => {
    const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {}) });
    testBrowser = browser;
    const page = await browser.newPage({ viewport: { width: 1500, height: 1500 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.log('PAGE_ERROR',error.message); });
    let lastChat;
    let failChat = false;
    await page.route('**/*', async route => {
        const req = route.request();
        const url = new URL(req.url());
        const pathname = url.pathname.replace(/^\/api(?=\/)/, '');
        if (url.origin !== base) return route.abort();
        if (url.pathname.endsWith('/ai-prompt/chat')) {
            lastChat = req.postDataJSON();
            return route.fulfill(failChat ? {status:400,json:{error:'模拟接口错误'}} : {json:{response:'模拟生成的新提示词'}});
        }
        if (!['GET', 'HEAD'].includes(req.method())) return route.fulfill({ status: 200, json: {} });
        if (pathname === '/settings') return route.fulfill({json:{'Comfy.VueNodes.Enabled':vue}});
        if (pathname === '/history') return route.fulfill({json:{}});
        if (pathname === '/extensions') return route.fulfill({ json: ['/extensions/comfyui_ai_prompt/ai_prompt.js'] });
        if (url.pathname.startsWith('/extensions/comfyui_ai_prompt/')) {
            const filename = path.basename(url.pathname);
            if (['ai_prompt.js', 'layout.js','ai_prompt.css'].includes(filename)) return route.fulfill({ contentType:filename.endsWith('.css')?'text/css':'text/javascript', body: fs.readFileSync(path.join(root, 'web', filename), 'utf8') });
        }
        return route.continue();
    });
    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.LiteGraph?.registered_node_types?.AIChatPrompt, { timeout: 60000 });
    await page.waitForTimeout(3000);
    await page.waitForFunction(expected => LiteGraph.vueNodesMode === expected, vue);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    for (const close of await page.getByText('Close', {exact:true}).all()) {
        if (await close.isVisible()) await close.click({force:true});
    }
    await page.evaluate(async () => {
        const { app } = await import('/scripts/app.js');
        window.layoutTestApp = app;
        app.graph.clear();
        const node = LiteGraph.createNode('AIChatPrompt');
        window.layoutTestNode = node;
        node.pos = [140, 180];
        app.graph.add(node);
        app.canvas.ds.scale = 1;
        app.canvas.ds.offset = [0, 0];
        app.graph.setDirtyCanvas(true, true);
    });
    await page.waitForTimeout(500);
    await page.screenshot({path:path.join(output,'debug.png'),fullPage:true});
    await page.getByRole('separator', { name: '调整系统提示词高度', exact: true }).waitFor({timeout:5000});
    await page.waitForTimeout(300);
    const read = () => page.evaluate(() => ({
        size: [...layoutTestNode.size],
        heights: { ...layoutTestNode.properties.ai_prompt_layout },
        widgets: layoutTestNode.widgets.map(w => ({name: w.name, type: w.type, y: w.y, height: w.computedHeight})),
    }));
    const start = await read();
    await page.screenshot({ path: path.join(output, 'initial.png'), fullPage: true });
    const handle = page.getByRole('separator', { name: '调整系统提示词高度', exact: true });
    let box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 90, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const dragged = await read();
    assert(Math.abs(dragged.heights.system_template - start.heights.system_template - 90) <= 2);
    assert(Math.abs(dragged.heights.question - start.heights.question) <= 2);
    assert(dragged.size[1] > start.size[1]);
    await page.evaluate(() => {
        layoutTestNode.setSize([400, 10000]);
        layoutTestNode.setSize([400, 700]);
    });
    await page.waitForTimeout(200);
    const small = await read();
    assert(small.size[1] < start.size[1]);
    assert(small.heights.system_template >= 90);
    assert(small.heights.result >= 110);
    await page.evaluate(() => {
        layoutTestApp.canvas.ds.scale = 0.5;
        layoutTestApp.graph.setDirtyCanvas(true, true);
    });
    await page.waitForTimeout(200);
    const beforeZoomDrag = await read();
    box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 40, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const zoomed = await read();
    assert(Math.abs(zoomed.heights.system_template - beforeZoomDrag.heights.system_template - 80) <= 2);
    await page.evaluate(async () => {
        const id = layoutTestNode.id;
        const serialized = layoutTestApp.graph.serialize();
        await layoutTestApp.loadGraphData(serialized);
        window.layoutTestNode = layoutTestApp.graph.getNodeById(id);
    });
    await page.waitForTimeout(300);
    const restored = await read();
    for (const key of Object.keys(zoomed.heights)) assert(Math.abs(restored.heights[key]-zoomed.heights[key]) <= 1);
    const keyboard = page.getByRole('separator', { name: '调整生成结果（可修改）高度', exact: true });
    await keyboard.focus();
    await keyboard.press('ArrowDown');
    const keyed = await read();
    assert.equal(keyed.heights.result, restored.heights.result + 10);
    await page.evaluate(() => {
        layoutTestApp.canvas.ds.scale = 1;
        layoutTestApp.graph.setDirtyCanvas(true, true);
        layoutTestNode.widgets.find(w=>w.name==='恢复默认布局').callback();
    });
    await page.waitForTimeout(200);
    const reset = await read();
    assert.deepEqual(reset.heights, {system_template:110,question:110,result:180,execution_controls:52,image_uploads:130});
    await page.getByRole('textbox', { name:'生成结果（可修改）', exact:true }).fill('保持工作流结果与编辑内容一致');
    assert.equal(await page.evaluate(()=>layoutTestNode.widgets.find(w=>w.name==='result').value), '保持工作流结果与编辑内容一致');
    await page.evaluate(()=>layoutTestNode.widgets.find(w=>w.name==='生成提示词').callback());
    await page.waitForFunction(()=>layoutTestNode.widgets.find(w=>w.name==='result').value==='模拟生成的新提示词');
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('textarea')).some(el=>el.getAttribute('aria-label')==='生成结果（可修改）'&&el.value==='模拟生成的新提示词'));
    const prompt = await page.evaluate(async()=>await layoutTestApp.graphToPrompt());
    const apiNode = Object.values(prompt.output).find(n=>n.class_type==='AIChatPrompt');
    assert.equal(apiNode.inputs.result, '模拟生成的新提示词');
    assert.equal(apiNode.inputs.system_template, 'You are a precise image prompt assistant.');
    assert.equal(apiNode.inputs.question, 'Describe the image as a concise generation prompt.');
    // The template socket must stay independent of the hidden native editor.
    await page.evaluate(() => {
        layoutTestNode.widgets.find(w=>w.name==='system_template').value='手工备用系统词';
        const template = LiteGraph.createNode('AIPromptTemplate');
        template.pos=[650,180];
        layoutTestApp.graph.add(template);
        template.widgets.find(w=>w.name==='template').value='模板当前内容';
        const slot=layoutTestNode.inputs.findIndex(i=>i.name==='system_template');
        if(slot<0) throw new Error('Missing template input');
        template.connect(0,layoutTestNode,slot);
        window.layoutTestTemplate=template;
    });
    assert.equal(await page.getByRole('textbox',{name:'系统提示词',exact:true}).getAttribute('readonly'),'');
    assert(await page.getByText('系统提示词（已连接模板）',{exact:true}).isVisible());
    const connected = await page.evaluate(async()=> {
        const prompt=await layoutTestApp.graphToPrompt();
        const slot=layoutTestNode.inputs.find(i=>i.name==='system_template');
        return {input:prompt.output[layoutTestNode.id].inputs.system_template, templateId:layoutTestTemplate.id, widget:slot.widget};
    });
    assert.deepEqual(connected.input,[String(connected.templateId),0]);
    assert.equal(connected.widget,undefined);
    await page.evaluate(()=>layoutTestNode.widgets.find(w=>w.name==='生成提示词').callback());
    assert.equal(lastChat.system_template,'模板当前内容');
    // Old workflows may have a converted-widget socket: migrate it on load.
    await page.evaluate(async()=>{
        const saved=layoutTestApp.graph.serialize();
        const savedNode=saved.nodes.find(n=>String(n.id)===String(layoutTestNode.id));
        if (!savedNode) throw new Error(JSON.stringify({ids:saved.nodes.map(n=>n.id),id:layoutTestNode.id}));
        savedNode.inputs.find(i=>i.name==='system_template').widget={name:'system_template'};
        const id=layoutTestNode.id;
        await layoutTestApp.loadGraphData(saved);
        window.layoutTestNode=layoutTestApp.graph.getNodeById(id);
    });
    assert.equal(await page.evaluate(()=>layoutTestNode.inputs.find(i=>i.name==='system_template').widget),undefined);
    const reloaded=await page.evaluate(async()=>await layoutTestApp.graphToPrompt());
    const nodeId=await page.evaluate(()=>layoutTestNode.id);
    assert.deepEqual(reloaded.output[nodeId].inputs.system_template,connected.input);
    await page.evaluate(()=>{
        const slot=layoutTestNode.inputs.findIndex(i=>i.name==='system_template');
        layoutTestNode.disconnectInput(slot);
        for(const n of [...layoutTestApp.graph._nodes]) if(n!==layoutTestNode) layoutTestApp.graph.remove(n);
    });
    await page.waitForFunction(()=>!document.querySelector('textarea[aria-label="系统提示词"]').readOnly);
    assert.equal(await page.getByRole('textbox',{name:'系统提示词',exact:true}).inputValue(),'手工备用系统词');
    // Failures must leave the reviewed result intact.
    failChat=true;
    await page.evaluate(()=>layoutTestNode.widgets.find(w=>w.name==='生成提示词').callback());
    assert(await page.locator('.ai-prompt-generation-error').isVisible());
    assert.equal(await page.getByRole('textbox',{name:'生成结果（可修改）',exact:true}).inputValue(),'模拟生成的新提示词');
    failChat=false;
    // Duplicate paths are valid: removing the middle item removes only that entry.
    const pixel='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    await page.evaluate(pixel=>{
        layoutTestNode.widgets.find(w=>w.name==='images').value=JSON.stringify([pixel,pixel,pixel]);
        layoutTestNode.onConfigure({});
    },pixel);
    const thumbnails=page.locator('.ai-prompt-thumbnail');
    await thumbnails.nth(2).waitFor();
    await page.mouse.move(10,10);
    assert.equal(await thumbnails.nth(1).locator('button').evaluate(el=>getComputedStyle(el).opacity),'0');
    await thumbnails.nth(1).hover();
    await page.waitForFunction(()=>getComputedStyle(document.querySelectorAll('.ai-prompt-remove-image')[1]).opacity==='1');
    await page.getByRole('button',{name:'删除第 2 张参考图片',exact:true}).click();
    assert.equal(await thumbnails.count(),2);
    assert.equal(await page.evaluate(()=>JSON.parse(layoutTestNode.widgets.find(w=>w.name==='images').value).length),2);
    await page.evaluate(async()=>{
        const id=layoutTestNode.id;
        await layoutTestApp.loadGraphData(layoutTestApp.graph.serialize());
        window.layoutTestNode=layoutTestApp.graph.getNodeById(id);
    });
    assert.equal(await thumbnails.count(),2);
    await thumbnails.nth(0).hover();
    await page.getByRole('button',{name:'删除第 1 张参考图片',exact:true}).click();
    assert.equal(await thumbnails.count(),1);
    await thumbnails.nth(0).hover();
    await page.getByRole('button',{name:'删除第 1 张参考图片',exact:true}).click();
    assert.equal(await thumbnails.count(),0);
    assert.equal(await page.evaluate(()=>layoutTestNode.widgets.find(w=>w.name==='images').value),'[]');
    await page.evaluate(async()=>{
        const saved=layoutTestApp.graph.serialize();
        const data=saved.nodes[0];
        delete data.properties.ai_prompt_layout;
        delete data.widgets_values_named;
        data.widgets_values=['OpenAI Chat','http://example.invalid/v1','fake-test-key','test-model','旧工作流系统词','旧工作流问题','旧工作流结果',false,false,'[]'];
        await layoutTestApp.loadGraphData(saved);
        window.layoutTestNode=layoutTestApp.graph.getNodeById(data.id);
    });
    await page.waitForTimeout(200);
    assert.equal(await page.getByRole('textbox',{name:'生成结果（可修改）',exact:true}).inputValue(),'旧工作流结果');
    assert.equal(await page.evaluate(()=>layoutTestNode.widgets.find(w=>w.name==='model').value),'test-model');
    assert.equal(await page.evaluate(()=>layoutTestNode.widgets.find(w=>w.name==='api_key').value),'fake-test-key');
    const workspaceBox = await page.locator('.ai-prompt-workspace').boundingBox();
    await page.screenshot({ path:path.join(output, `layout-${vue?'vue':'canvas'}.png`), clip:{x:Math.max(0,workspaceBox.x-20),y:Math.max(0,workspaceBox.y-260),width:workspaceBox.width+40,height:workspaceBox.height+330} });
    await page.evaluate(()=>{const template=LiteGraph.createNode('AIPromptTemplate');layoutTestApp.graph.clear();template.pos=[140,180];layoutTestApp.graph.add(template);window.layoutTestTemplate=template;});
    const templateHandle = page.getByRole('separator',{name:'调整系统提示词模板高度',exact:true});
    await templateHandle.waitFor();
    await page.waitForTimeout(100);
    const templateBefore = await templateHandle.evaluate(el=>el.parentElement.getBoundingClientRect().height);
    const templateBox = await templateHandle.boundingBox();
    await page.mouse.move(templateBox.x+templateBox.width/2,templateBox.y+templateBox.height/2);
    await page.mouse.down();
    await page.mouse.move(templateBox.x+templateBox.width/2,templateBox.y+templateBox.height/2+60,{steps:5});
    await page.mouse.up();
    await page.waitForTimeout(100);
    const templateAfter = await templateHandle.evaluate(el=>el.parentElement.getBoundingClientRect().height);
    assert(Math.abs(templateAfter-templateBefore-60)<=2);
    console.log(`PASS (${vue?'vue':'canvas'}): layout, template socket/migration/reload, request template, manual fallback, error preservation, hover image removal, editor sync`);
    assert.deepEqual(errors,[]);
    console.log('PAGE_ERRORS', JSON.stringify(errors));
    await browser.close();
})().catch(async error => { console.error(error); await testBrowser?.close(); process.exitCode = 1; });

