const html = `
<div class="yd-head">
  <div><strong>故事导演</strong><span data-d="room"></span></div>
  <button data-d="close" class="yd-icon" type="button" title="收起（不停止连跑）" aria-label="收起">×</button>
</div>
<nav aria-label="导演功能">
  <button data-tab="talk">商量剧情</button>
  <button data-tab="run">编排与代写</button>
  <button data-tab="setup">连接与预设</button>
</nav>
<div data-d="status" class="yd-status" role="status" aria-live="polite"></div>
<main class="yd-page" data-page="talk">
  <div data-d="thread" class="yd-thread" role="log"></div>
  <div data-d="talkOffer" class="yd-row yd-wrap" hidden>
    <button data-d="review" data-work>查看待定方案</button>
    <small>未采用，仍可接着改。</small>
  </div>
  <label class="yd-sr" for="yd-note">给导演的消息</label>
  <textarea id="yd-note" data-d="note" rows="3" placeholder="例：用六轮写完这段，最后才拿出信。直接帮我排好每轮候选。"></textarea>
  <div class="yd-row">
    <button data-d="clear" data-work class="yd-text">清空讨论</button>
    <span class="yd-spacer"></span>
    <button data-d="ask" class="yd-action" data-work>发给导演</button>
  </div>
</main>
<main class="yd-page" data-page="run" hidden>
  <details data-d="outline" class="yd-outline" open>
    <summary>剧情大纲与要求</summary>
    <div class="yd-stack">
      <details class="yd-tools">
        <summary>从私聊导入（可选）</summary>
        <div class="yd-row yd-wrap">
          <button data-d="plan" data-work>提炼大纲 · 1 次请求</button>
          <button data-d="use" data-work>复制上条 · 本地</button>
        </div>
      </details>
      <label>长线大纲<textarea data-d="direction" rows="4" placeholder="从哪里开始，想经历哪些变化，最后走到哪一步？可直接填写或从私聊提炼。"></textarea></label>
      <label>额外要求（可选）<textarea data-d="requirements" rows="2" placeholder="例如：前 3 轮只试探，最后才拿出信。别替对方回答。"></textarea></label>
      <div class="yd-grid">
        <label>代写谁<input data-d="actor" maxlength="80" placeholder="当前玩家"></label>
        <label>总轮数（1–50）<input data-d="rounds" type="number" min="1" max="50" value="10"></label>
      </div>
      <div class="yd-row yd-wrap">
        <button data-d="arrange" class="yd-action" data-work>生成逐轮计划</button>
        <small data-d="arrangeInfo">先排好每轮的目标和候选消息，不会发送。</small>
      </div>
    </div>
  </details>
  <div data-d="boardBar" class="yd-row yd-wrap" hidden>
    <strong data-d="progress" class="yd-grow"></strong>
    <button data-d="resetPlan" data-work class="yd-text">清除计划</button>
  </div>
  <div data-d="notice" class="yd-notice" hidden></div>
  <section data-d="recovery" class="yd-recovery" hidden>
    <strong data-d="recoveryRound"></strong>
    <small>先查看主聊天，再决定是否计为完成。以下操作仅调整计划，不会自动发送或删除聊天消息。</small>
    <details><summary>查看待确认的原稿</summary><p data-d="recoveryLine"></p></details>
    <button data-d="reconcile" data-work class="yd-action">确认已完成 · 进度 +1</button>
    <button data-d="retryPending" data-work>保留本轮 · 解除待确认</button>
    <button data-d="skipPending" data-work class="yd-text">跳过本轮 · 删除候选</button>
  </section>
  <details class="yd-manual" data-d="manual">
    <summary data-d="manualLabel">手写下一条（可选）</summary>
    <textarea data-d="draft" aria-label="下一条实发稿" maxlength="800" rows="3" placeholder="这里有文字时，下一轮按原文发送。留空让导演根据最新正文改写。"></textarea>
  </details>
  <div class="yd-row yd-wrap">
    <button data-d="preview" data-work>预览一条</button>
    <button data-d="once" data-work>只跑 1 轮</button>
    <button data-d="start" class="yd-action" data-work>开始连跑</button>
  </div>
  <small data-d="runInfo">不生成计划也可直接代写。每轮发一条玩家消息，读完角色回复再继续。</small>
  <div class="yd-recent" data-d="recent" hidden></div>
  <div data-d="board" class="yd-board" hidden></div>
</main>
<main class="yd-page" data-page="setup" hidden>
  <details class="yd-outline">
    <summary class="yd-update-title">插件更新 · <span data-d="loadedVersion"></span> <span data-d="updateVersion" class="yd-update-version" data-state="idle" aria-live="polite">未检查</span></summary>
    <div class="yd-stack">
      <small data-d="updateInfo" class="yd-update-info" role="status" aria-live="polite">当前显示的是已加载版本。检查更新可查看远端版本号。</small>
      <div class="yd-row yd-wrap">
        <button data-d="checkUpdate" data-work>检查更新</button>
        <button data-d="pullUpdate" data-work class="yd-action">直接拉取更新</button>
        <button data-d="reloadUpdate" data-work hidden>刷新页面</button>
      </div>
    </div>
  </details>
  <label>导演连接<select data-d="mode"></select></label>
  <div data-d="custom" class="yd-stack">
    <label>API 地址<input data-d="url" type="url" spellcheck="false" placeholder="https://example.com/v1"></label>
    <div class="yd-field">
      <label for="yd-key">API 密钥</label>
      <div class="yd-row"><input id="yd-key" data-d="key" type="password" autocomplete="new-password" placeholder="无需密钥时留空">
      <button data-d="forget" data-work hidden>忘记密钥</button></div>
      <small data-d="keyInfo"></small>
    </div>
    <div class="yd-field">
      <label data-d="modelLabel" for="yd-model-list">模型 ID</label>
      <div class="yd-row">
        <select id="yd-model-list" data-d="models" aria-label="可选模型"></select>
        <button data-d="fetch" data-work>拉取模型</button>
      </div>
      <input id="yd-manual-model" data-d="model" aria-label="手动填写模型 ID" spellcheck="false" placeholder="也可以手动输入模型 ID">
      <small data-d="count"></small>
    </div>
  </div>
  <details class="yd-outline">
    <summary>导演预设 · <span data-d="ruleName">长线导演</span></summary>
    <div class="yd-stack">
      <label>编辑部分<select data-d="rulePart"></select></label>
      <textarea rows="7" data-d="ruleText" aria-label="导演预设内容"></textarea>
      <div class="yd-row yd-wrap">
        <button data-d="restoreRule" data-work>恢复本段默认</button>
        <button data-d="saveRules" data-work>保存导演预设</button>
      </div>
      <small>对所有聊天生效。留空使用内置规则。消息交稿格式由插件处理。</small>
    </div>
  </details>
  <label>叠加酒馆预设（可选）<select data-d="preset"></select></label>
  <small data-d="presetInfo"></small>
  <details data-d="worldDetails" class="yd-outline">
    <summary>全局世界书 · 导演参考</summary>
    <div class="yd-stack">
      <label>读取范围<select data-d="worldMode">
        <option value="off">不读取（默认）</option>
        <option value="all">跟随当前全部全局挂载</option>
        <option value="selected">指定已挂载的世界书</option>
      </select></label>
      <small data-d="worldMountInfo"></small>
      <div data-d="worldOptions" class="yd-stack" hidden>
        <div data-d="worldList" class="yd-world-list" hidden></div>
        <small data-d="worldMissing" hidden></small>
        <label>读取条目<select data-d="worldEntries">
          <option value="enabled">全部启用条目（含关键词条目）</option>
          <option value="constant">仅常驻条目</option>
        </select></label>
        <label>世界书资料字符上限<select data-d="worldLimit">
          <option value="12000">12,000 字符</option>
          <option value="30000">30,000 字符（默认）</option>
          <option value="60000">60,000 字符</option>
          <option value="120000">120,000 字符</option>
          <option value="200000">200,000 字符</option>
        </select></label>
        <div class="yd-row yd-wrap">
          <button data-d="worldInspect" data-work>检查读取量</button>
        </div>
        <small data-d="worldReadInfo" role="status" aria-live="polite"></small>
      </div>
      <div class="yd-row yd-wrap"><button data-d="worldRefresh" data-work>刷新挂载列表</button></div>
      <small>仅对当前聊天保存。选中的启用条目会作为参考资料发给导演模型（包括独立 API），不是按关键词激活的结果。超出上限会停止请求，不会静默截断。不修改酒馆原本的世界书与挂载状态。</small>
    </div>
  </details>
  <details data-d="historyDetails" class="yd-outline">
    <summary>柏宝书 · 剧情记忆 · <span data-d="historyState">未开启</span></summary>
    <div class="yd-stack">
      <label class="yd-check"><input type="checkbox" data-d="historyEnabled">为当前聊天读取早期摘要</label>
      <small>最近几条读正文，更早的剧情读摘要。开启后，摘要会发给导演模型（包括独立 API）。设置按聊天自动保存。</small>
      <div data-d="historyOptions" class="yd-stack" hidden>
        <label>摘要字符上限<select data-d="historyLimit"></select></label>
        <div class="yd-row yd-wrap">
          <button data-d="historyInspect" data-work>检查读取量</button>
          <small>仅在本机检查，不请求模型。</small>
        </div>
        <small data-d="historyReadInfo" role="status" aria-live="polite"></small>
        <small>缺少摘要时只读已有部分。超限或读取失败时停止请求。</small>
      </div>
    </div>
  </details>
  <div class="yd-grid">
    <label>读取最近几条<input type="number" data-d="depth" min="1" max="12" value="6"></label>
    <label>输出上限（tokens）<input type="number" data-d="tokens" min="256" max="32768" value="4096"></label>
  </div>
  <label class="yd-check"><input type="checkbox" data-d="defaults">使用接口默认采样参数</label>
  <div class="yd-row yd-wrap">
    <button data-d="test" data-work>测试连接</button>
    <button data-d="save" class="yd-action" data-work>保存并去讨论</button>
  </div>
</main>
<footer data-d="footer" hidden>
  <div class="yd-grow"><div class="yd-row"><span data-d="step"></span><span data-d="elapsed"></span></div><progress data-d="meter" max="1" value="0"></progress></div>
  <button data-d="stop" class="yd-stop">暂停</button>
</footer>
<dialog data-d="proposal" aria-labelledby="yd-confirm-title" class="yd-confirm">
  <div class="yd-confirm-head">
    <strong id="yd-confirm-title" data-d="offerTitle">采用这份方案？</strong>
    <small data-d="offerInfo"></small>
  </div>
  <div data-d="offerBody" class="yd-preview"></div>
  <div class="yd-confirm-foot">
    <small data-d="offerCost"></small>
    <div class="yd-row yd-wrap">
      <button data-d="reject" class="yd-text">不采用</button>
      <span class="yd-spacer"></span>
      <button data-d="later" autofocus>继续商量</button>
      <button data-d="accept" class="yd-action">采用</button>
    </div>
  </div>
</dialog>`;

export function mountPanel() {
    const root = document.createElement('section');
    root.id = 'yd-story-director';
    root.hidden = true;
    root.setAttribute('role','region');
    root.setAttribute('aria-label','故事导演');
    root.innerHTML = html;
    const mini = document.createElement('div');
    mini.id = 'yd-director-live';
    mini.hidden = true;
    mini.innerHTML = '<button data-d="show" title="打开故事导演"></button><button data-d="pause" class="yd-stop">暂停</button>';
    document.body.append(root, mini);

    const el = Object.fromEntries([root,mini].flatMap(node => Array.from(node.querySelectorAll('[data-d]')).map(c=>[c.dataset.d,c])));
    function tab(value) {
        for (const b of root.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed',String(b.dataset.tab===value));
        for (const p of root.querySelectorAll('[data-page]')) p.hidden = p.dataset.page!==value;
        if (value==='talk') el.thread.scrollTop = el.thread.scrollHeight;
    }
    for (const button of root.querySelectorAll('[data-tab]')) button.onclick = () => tab(button.dataset.tab);
    const hide = () => { root.hidden = true; mini.hidden = el.footer.hidden; };
    el.close.onclick = hide;
    root.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); if (el.proposal.open) el.later.click(); else hide(); }
    });
    root.addEventListener('keyup', e=>e.stopPropagation());
    const menu = document.createElement('div');
    menu.className = 'list-group-item flex-container flexGap5 interactable';
    menu.innerHTML = '<i class="fa-solid fa-clapperboard fa-fw" aria-hidden="true"></i><span>故事导演</span>';
    menu.tabIndex=0; menu.setAttribute('role','button');
    menu.onkeydown = e=>{ if (e.key==='Enter'||e.key===' ') { e.preventDefault(); menu.click(); } };
    const settings = document.createElement('button');
    settings.type='button'; settings.className='menu_button menu_button_icon'; settings.textContent='打开故事导演';
    function addEntry() {
        const m = document.getElementById('extensionsMenu');
        const s = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (m && !menu.isConnected) m.prepend(menu);
        if (s && !settings.isConnected) s.prepend(settings);
        return Boolean(m && s);
    }
    if (!addEntry()) {
        const watcher = new MutationObserver(()=>{ if(addEntry()) watcher.disconnect(); });
        watcher.observe(document.body,{subtree:true,childList:true});
        setTimeout(()=>watcher.disconnect(),30000);
    }
    return { root, mini, el, menu, settings, tab };
}
