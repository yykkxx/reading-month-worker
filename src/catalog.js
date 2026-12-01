/* 站内书目快照：由 main/mock/api/feed.json 生成（60 本，生成时间 2026-11-28T11:00:00.000Z）。
 *
 * 每条字段：
 *   name 书名 / author 作者 / category 分类 / n 站内书评数 /
 *   likes 点赞 / comments 评论 / views 浏览 / postId 对应帖子 id。
 *
 * 只读数据 + 纯函数，不引入任何外部依赖。feed.json 改了要重新生成（脚本见 API-V3.md 附录）。
 * 给模型看的摘要由 prompt.js 的 catalogDigest / stationBlock 负责，这里只做数据与检索。
 */

const BOOKS = [
  { name: "三体", author: "刘慈欣", category: "科幻", n: 1, likes: 2, comments: 4, views: 59, postId: 1001 },
  { name: "活着", author: "余华", category: "小说", n: 1, likes: 3, comments: 4, views: 56, postId: 1002 },
  { name: "你当像鸟飞往你的山", author: "塔拉·韦斯特弗", category: "成长", n: 1, likes: 4, comments: 4, views: 80, postId: 1003 },
  { name: "万历十五年", author: "黄仁宇", category: "历史", n: 1, likes: 5, comments: 3, views: 100, postId: 1004 },
  { name: "自私的基因", author: "理查德·道金斯", category: "生化", n: 1, likes: 6, comments: 3, views: 66, postId: 1005 },
  { name: "月光落在左手上", author: "余秀华", category: "诗歌", n: 1, likes: 7, comments: 3, views: 110, postId: 1006 },
  { name: "百年孤独", author: "加西亚·马尔克斯", category: "小说", n: 1, likes: 8, comments: 4, views: 50, postId: 1007 },
  { name: "娱乐至死", author: "尼尔·波兹曼", category: "社科", n: 1, likes: 2, comments: 3, views: 24, postId: 1008 },
  { name: "人类简史", author: "尤瓦尔·赫拉利", category: "人文", n: 1, likes: 3, comments: 3, views: 64, postId: 1009 },
  { name: "时间简史", author: "史蒂芬·霍金", category: "科幻", n: 1, likes: 53, comments: 3, views: 328, postId: 1010 },
  { name: "被讨厌的勇气", author: "岸见一郎", category: "成长", n: 1, likes: 50, comments: 3, views: 213, postId: 1011 },
  { name: "局外人", author: "阿尔贝·加缪", category: "小说", n: 1, likes: 46, comments: 4, views: 294, postId: 1012 },
  { name: "显微镜下的大明", author: "马伯庸", category: "历史", n: 1, likes: 67, comments: 3, views: 231, postId: 1013 },
  { name: "基因传", author: "悉达多·穆克吉", category: "生化", n: 1, likes: 84, comments: 3, views: 253, postId: 1014 },
  { name: "我与地坛", author: "史铁生", category: "人文", n: 1, likes: 58, comments: 3, views: 358, postId: 1015 },
  { name: "海子诗全集", author: "海子", category: "诗歌", n: 1, likes: 43, comments: 3, views: 169, postId: 1016 },
  { name: "房思琪的初恋乐园", author: "林奕含", category: "小说", n: 1, likes: 105, comments: 4, views: 668, postId: 1017 },
  { name: "枪炮、病菌与钢铁", author: "贾雷德·戴蒙德", category: "社科", n: 1, likes: 107, comments: 3, views: 471, postId: 1018 },
  { name: "球状闪电", author: "刘慈欣", category: "科幻", n: 1, likes: 68, comments: 3, views: 199, postId: 1019 },
  { name: "当呼吸化为空气", author: "保罗·卡拉尼什", category: "成长", n: 1, likes: 88, comments: 3, views: 427, postId: 1020 },
  { name: "小王子", author: "安托万·德·圣埃克苏佩里", category: "小说", n: 1, likes: 114, comments: 4, views: 559, postId: 1021 },
  { name: "美的历程", author: "李泽厚", category: "人文", n: 1, likes: 76, comments: 3, views: 368, postId: 1022 },
  { name: "细胞生命的礼赞", author: "刘易斯·托马斯", category: "生化", n: 1, likes: 134, comments: 3, views: 758, postId: 1023 },
  { name: "人类群星闪耀时", author: "斯蒂芬·茨威格", category: "历史", n: 1, likes: 75, comments: 3, views: 500, postId: 1024 },
  { name: "飞鸟集", author: "拉宾德拉纳特·泰戈尔", category: "诗歌", n: 1, likes: 67, comments: 3, views: 362, postId: 1025 },
  { name: "挪威的森林", author: "村上春树", category: "小说", n: 1, likes: 164, comments: 4, views: 488, postId: 1026 },
  { name: "乌合之众", author: "古斯塔夫·勒庞", category: "社科", n: 1, likes: 116, comments: 3, views: 376, postId: 1027 },
  { name: "银河帝国：基地", author: "艾萨克·阿西莫夫", category: "科幻", n: 1, likes: 77, comments: 3, views: 422, postId: 1028 },
  { name: "一个人的朝圣", author: "蕾秋·乔伊斯", category: "成长", n: 1, likes: 188, comments: 3, views: 885, postId: 1029 },
  { name: "乡土中国", author: "费孝通", category: "人文", n: 1, likes: 98, comments: 3, views: 366, postId: 1030 },
  { name: "围城", author: "钱钟书", category: "小说", n: 1, likes: 218, comments: 4, views: 892, postId: 1031 },
  { name: "万物简史", author: "比尔·布莱森", category: "生化", n: 1, likes: 207, comments: 3, views: 756, postId: 1032 },
  { name: "叫魂", author: "孔飞力", category: "历史", n: 1, likes: 237, comments: 3, views: 832, postId: 1033 },
  { name: "顾城的诗", author: "顾城", category: "诗歌", n: 1, likes: 97, comments: 3, views: 567, postId: 1034 },
  { name: "白夜行", author: "东野圭吾", category: "小说", n: 1, likes: 228, comments: 4, views: 759, postId: 1035 },
  { name: "我的二本学生", author: "黄灯", category: "社科", n: 1, likes: 134, comments: 3, views: 372, postId: 1036 },
  { name: "你一生的故事", author: "特德·姜", category: "科幻", n: 1, likes: 149, comments: 3, views: 861, postId: 1037 },
  { name: "步履不停", author: "是枝裕和", category: "成长", n: 1, likes: 163, comments: 3, views: 819, postId: 1038 },
  { name: "呼兰河传", author: "萧红", category: "小说", n: 1, likes: 207, comments: 3, views: 770, postId: 1039 },
  { name: "中国哲学简史", author: "冯友兰", category: "人文", n: 1, likes: 146, comments: 3, views: 640, postId: 1040 },
  { name: "癌症传", author: "悉达多·穆克吉", category: "生化", n: 1, likes: 236, comments: 3, views: 1240, postId: 1041 },
  { name: "中国历代政治得失", author: "钱穆", category: "历史", n: 1, likes: 304, comments: 3, views: 1721, postId: 1042 },
  { name: "二十首情诗和一首绝望的歌", author: "巴勃罗·聂鲁达", category: "诗歌", n: 1, likes: 246, comments: 3, views: 1388, postId: 1043 },
  { name: "月亮与六便士", author: "威廉·萨默塞特·毛姆", category: "小说", n: 1, likes: 180, comments: 3, views: 858, postId: 1044 },
  { name: "规训与惩罚", author: "米歇尔·福柯", category: "社科", n: 1, likes: 161, comments: 3, views: 702, postId: 1045 },
  { name: "沙丘", author: "弗兰克·赫伯特", category: "科幻", n: 1, likes: 341, comments: 3, views: 1936, postId: 1046 },
  { name: "天朝的崩溃", author: "茅海建", category: "历史", n: 1, likes: 159, comments: 3, views: 733, postId: 1047 },
  { name: "人的境况", author: "汉娜·阿伦特", category: "人文", n: 1, likes: 239, comments: 3, views: 763, postId: 1048 },
  { name: "火星救援", author: "安迪·威尔", category: "科幻", n: 1, likes: 0, comments: 0, views: 0, postId: 1049 },
  { name: "平凡的世界", author: "路遥", category: "小说", n: 1, likes: 0, comments: 0, views: 0, postId: 1050 },
  { name: "病隙碎笔", author: "史铁生", category: "人文", n: 1, likes: 0, comments: 0, views: 0, postId: 1051 },
  { name: "史记", author: "司马迁", category: "历史", n: 1, likes: 0, comments: 0, views: 0, postId: 1052 },
  { name: "社会学的想象力", author: "C.赖特·米尔斯", category: "社科", n: 1, likes: 0, comments: 0, views: 0, postId: 1053 },
  { name: "也许你该找个人聊聊", author: "洛莉·戈特利布", category: "成长", n: 1, likes: 0, comments: 0, views: 0, postId: 1054 },
  { name: "麦田里的守望者", author: "J.D.塞林格", category: "小说", n: 1, likes: 0, comments: 0, views: 0, postId: 1055 },
  { name: "唐诗三百首", author: "蘅塘退士", category: "诗歌", n: 1, likes: 0, comments: 0, views: 0, postId: 1056 },
  { name: "第三种黑猩猩", author: "贾雷德·戴蒙德", category: "生化", n: 1, likes: 0, comments: 0, views: 0, postId: 1057 },
  { name: "罗马人的故事", author: "盐野七生", category: "历史", n: 1, likes: 0, comments: 0, views: 0, postId: 1058 },
  { name: "少有人走的路", author: "M.斯科特·派克", category: "成长", n: 1, likes: 0, comments: 0, views: 0, postId: 1059 },
  { name: "华氏451", author: "雷·布拉德伯里", category: "科幻", n: 1, likes: 0, comments: 0, views: 0, postId: 1060 },
];

/* 分类统计只在模块加载时算一次 */
const CATEGORIES = (() => {
  const counts = new Map();
  for (const b of BOOKS) counts.set(b.category, (counts.get(b.category) || 0) + 1);
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'));
})();

const SORT_KEYS = { likes: 'likes', comments: 'comments', views: 'views' };

/* 归一：去书名号/标点、压空白、小写；compact 再去掉空格，方便中文包含匹配 */
function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[《》〈〉「」『』“”"'’·・,，。.!！?？:：;；、/\\|()[\]{}<>\s]+/g, ' ')
    .trim();
}

function compact(s) {
  return norm(s).replace(/\s+/g, '');
}

/* 单本书的相关度：书名 > 作者 > 分类 > 关键词/二字近似 */
function scoreOf(book, rawQuery) {
  const q = norm(rawQuery);
  const qc = compact(q);
  if (!qc) return 0;
  const name = compact(book.name);
  const author = compact(book.author);
  const cat = compact(book.category);

  let score = 0;
  if (name === qc) score = 120;
  else if (name.includes(qc)) score = 100 - Math.min(20, name.length - qc.length);
  else if (qc.includes(name) && name.length >= 2) score = 90;
  else if (author && (author.includes(qc) || qc.includes(author))) score = 72;
  else if (cat === qc) score = 60;
  // 长句里直接出现分类名（「站里哪本科幻…」）也算命中分类
  else if (cat && qc.includes(cat)) score = 55;

  // 二字片段近似只用于短查询：长句里的「被讨」「讨论」容易把无关书名顶上来
  for (const raw of (qc.length <= 12 ? q.split(' ') : [])) {
    const t = compact(raw);
    if (t.length < 2) continue;
    if (name.includes(t)) score = Math.max(score, 70 - Math.min(15, name.length - t.length));
    else if (author.includes(t)) score = Math.max(score, 48);
    else if (cat.includes(t)) score = Math.max(score, 42);
    else {
      // 中文没有分词：用二字片段近似，命中越多越相关
      let hits = 0;
      for (let i = 0; i + 2 <= t.length; i++) {
        const g = t.slice(i, i + 2);
        if (name.includes(g)) hits += 3;
        else if (author.includes(g)) hits += 2;
        else if (cat.includes(g)) hits += 2;
      }
      if (hits >= 2) score = Math.max(score, 20 + hits);
    }
  }
  return score;
}

function compare(sort) {
  const key = SORT_KEYS[String(sort || '').toLowerCase()] || 'likes';
  return (a, b) =>
    (b[key] || 0) - (a[key] || 0) ||
    (b.likes || 0) - (a.likes || 0) ||
    (b.views || 0) - (a.views || 0) ||
    a.postId - b.postId;
}

/**
 * 站内找书：按书名 / 作者 / 分类 / 关键词匹配，相关度优先，同相关度按 sort 降序。
 * @param {string} query 关键词（书名、作者、分类或主题）
 * @param {{limit?: number, category?: string, sort?: 'likes'|'comments'|'views'}} [opts]
 * @returns {Array<object>} 书对象副本（name/author/category/n/likes/comments/views/postId）
 */
export function findBooks(query, { limit = 6, category = '', sort = 'likes' } = {}) {
  const lim = Math.max(1, Math.min(20, Number(limit) || 6));
  const cat = compact(category);
  let pool = BOOKS;
  if (cat) {
    pool = pool.filter((b) => {
      const c = compact(b.category);
      return c === cat || c.includes(cat) || cat.includes(c);
    });
  }
  const q = String(query || '').trim();
  const scored = q
    ? pool.map((b) => ({ b, score: scoreOf(b, q) })).filter((x) => x.score > 0)
    : pool.map((b) => ({ b, score: 0 }));
  scored.sort((x, y) => y.score - x.score || compare(sort)(x.b, y.b));
  return scored.slice(0, lim).map((x) => ({ ...x.b }));
}

/* 回答正文里提到的站内书：先认《…》，再认直接出现的书名；按出现位置排序 */
export function booksInText(text, { limit = 3 } = {}) {
  const raw = String(text || '');
  if (!raw) return [];
  const lim = Math.max(1, Math.min(10, Number(limit) || 3));
  const found = new Map(); // postId -> { index, book }
  const take = (book, index) => {
    if (!book) return;
    const cur = found.get(book.postId);
    if (cur == null || index < cur.index) found.set(book.postId, { index, book });
  };
  const byCompact = new Map(BOOKS.map((b) => [compact(b.name), b]));

  const re = /《([^》\n]{1,40})》/g;
  let m;
  while ((m = re.exec(raw))) {
    const title = compact(m[1]);
    if (!title) continue;
    const book =
      byCompact.get(title) ||
      BOOKS.find((b) => {
        const n = compact(b.name);
        return n.length >= 2 && (n.includes(title) || title.includes(n));
      });
    take(book, m.index);
    if (found.size >= lim) break;
  }

  for (const book of BOOKS) {
    if (found.has(book.postId)) continue;
    if (!book.name) continue;
    const index = raw.indexOf(book.name);
    if (index < 0) continue;
    const distinctive = [...book.name].length >= 3;
    // 两字书名（活着/围城/三体…）容易撞普通词：正文里同时出现作者才算
    if (!distinctive && !(book.author && raw.includes(book.author))) continue;
    take(book, index);
    if (found.size >= lim) break;
  }

  return [...found.values()]
    .sort((a, b) => a.index - b.index)
    .slice(0, lim)
    .map((x) => ({ ...x.book }));
}

/* 站内概览：总本数、各分类数量与分类榜首、全站三张榜（赞/评论/浏览） */
export function catalogOverview() {
  const categories = CATEGORIES.map((c) => {
    const inCat = BOOKS.filter((b) => b.category === c.name);
    const byLikes = inCat.slice().sort(compare('likes'));
    const byViews = inCat.slice().sort(compare('views'));
    return {
      ...c,
      top: byLikes[0] ? { ...byLikes[0] } : null,
      topViews: byViews[0] ? { ...byViews[0] } : null,
    };
  });
  const board = (key) => [...BOOKS].sort(compare(key)).slice(0, 3).map((b) => ({ ...b }));
  return {
    total: BOOKS.length,
    categories,
    top: board('likes'),
    topViews: board('views'),
    topComments: board('comments'),
  };
}

/* 按帖子 id 反查书（前端从 refs 点进书评时用） */
export function bookByPostId(id) {
  const pid = Number(id);
  if (!Number.isFinite(pid)) return null;
  const book = BOOKS.find((b) => b.postId === pid);
  return book ? { ...book } : null;
}

export default { books: BOOKS };
