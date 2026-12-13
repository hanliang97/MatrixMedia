// 只读核验：使用与编辑器相同的 Electron session 打开头条作品管理，不操作原编辑页。
const MANAGE = 'https://mp.toutiao.com/profile_v4/manage/content/all';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// 序列化到作品管理页执行，不依赖外层变量。只返回当前标题对应的文章，不读取账号或正文。
export function readArticleList(title) {
  if (location.origin !== 'https://mp.toutiao.com' || location.pathname !== '/profile_v4/manage/content/all') return null;
  const root = document.querySelector('main') || document.body;
  const cards = Array.from(root.querySelectorAll('.article-card-bone'));
  const rows = [];
  for (const card of cards) {
    if (!card.getClientRects().length) continue;
    const label = card.querySelector('.title');
    if (!label || label.textContent.trim() !== title) continue;
    const link = card.querySelector('a.title[href]');
    const match = link && /^https:\/\/www\.toutiao\.com\/item\/(\d+)\/?(?:\?|$)/.exec(link.href);
    const lines = card.innerText.split(/\n+/).map(s => s.trim());
    if (lines.includes('由文章生成')) continue;
    const tags = [...card.querySelectorAll('.byte-tag')].filter(el => el.getClientRects().length).map(el => el.textContent.trim());
    rows.push({
      id: match ? match[1] : '',
      published: tags.includes('已发布'),
      reviewing: tags.includes('审核中') || tags.includes('待审核'),
      time: lines.find(t => /^\d{2}-\d{2} \d{2}:\d{2}$/.test(t)) || '',
    });
  }
  // 空列表不能在初始骨架屏就采信。等待作品列表请求结束并出现空态。
  const empty = root.innerText.includes('暂无作品') && performance.getEntriesByType('resource').some(entry =>
    entry.responseEnd > 0 && entry.name.includes('/mp_provider/'));
  return cards.length || empty ? rows : null;
}

export function newSubmittedArticle(before, after, start, now) {
  if (!Array.isArray(before) || !Array.isArray(after)) return null;
  const existing = new Set(before.map(row => row.id));
  const matches = after.filter(row => {
    if (!row.published && !row.reviewing) return false;
    if (row.id && existing.has(row.id)) return false;
    // 审核卡片可能没有公开链接。基线里有无法排除的同名卡片时，不认领它。
    if (!row.id && (!row.reviewing || before.length)) return false;
    if (before.some(old => !old.id && (!old.time || old.time === row.time))) return false;
    if (row.id && !/^\d+$/.test(row.id)) return false;
    // 管理页时间精度到分钟，按本次确认的时间窗口比对，不把同名旧作当作成功。
    const m = /^(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(row.time);
    if (!m) return false;
    return [new Date(start).getFullYear(), new Date(now).getFullYear()].some(year => {
      const t = new Date(year, +m[1]-1, +m[2], +m[3], +m[4]).getTime();
      return t >= Math.floor(start / 60000) * 60000 && t <= now;
    });
  });
  if (matches.length !== 1) return null;
  const row = matches[0];
  if (row.reviewing) return { reviewStatus: 'pending', message: '头条已收稿，文章审核中' };
  return { publishVerified: true, publishWorkUrl: `https://www.toutiao.com/item/${row.id}/`, message: '已在头条作品管理核实：文章已发布' };
}

export function createArticleListReader(editor, title) {
  if (!editor || editor.isDestroyed()) return null;
  const {BrowserWindow} = require('electron');
  const reader = new BrowserWindow({show:false, webPreferences:{session:editor.webContents.session,
    sandbox:true, nodeIntegration:false, contextIsolation:true, backgroundThrottling:false}});
  reader.webContents.setUserAgent(editor.webContents.getUserAgent());
  reader.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  const close = () => { if (!reader.isDestroyed()) reader.destroy(); };
  editor.once('closed', close);
  return {
    async snapshot() {
      let loaded = false, failed = false;
      reader.loadURL(MANAGE).then(()=>{loaded=true;},()=>{failed=true;});
      const deadline = Date.now()+12000;
      do {
        if (failed || reader.isDestroyed()) return null;
        if (loaded) {
          const rows = await reader.webContents.executeJavaScript(`(${readArticleList.toString()})(${JSON.stringify(title)})`).catch(()=>null);
          if (Array.isArray(rows)) return rows;
        }
        await sleep(300);
      } while (Date.now()<deadline);
      return null;
    },
    close() {editor.removeListener('closed', close);close();},
  };
}
