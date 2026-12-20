const request = require('supertest');
const XLSX = require('xlsx');
const app = require('../app');
const sequelize = require('../config/database');
const { Event, Category, File } = require('../models');
const { createUser, login, TEST_PASSWORD } = require('./helpers');

let userA;
let userB;
let tokenA;
let tokenB;

const buildEvent = (overrides = {}) => ({
  title: '测试事件',
  content: '测试内容',
  startDate: '2026-11-01',
  endDate: '2026-11-30',
  status: '进行中',
  type: { level1: '工作' },
  files: [],
  ...overrides
});

const createEventViaApi = async (token, overrides = {}) => {
  const res = await request(app)
    .post('/api/events')
    .send(buildEvent(overrides))
    .set('Authorization', `Bearer ${token}`);
  return res;
};

beforeAll(async () => {
  await sequelize.sync({ force: true });
  userA = await createUser({ username: 'evA' });
  userB = await createUser({ username: 'evB' });
  tokenA = (await login(userA.email)).token;
  tokenB = (await login(userB.email)).token;

  await Event.bulkCreate([
    { userId: userA.id, title: '写周报', content: '整理本周工作', typeLevel1: '工作', status: '进行中', startDate: '2026-11-01' },
    { userId: userA.id, title: '聚餐', content: '团队聚餐', typeLevel1: '生活', status: '已完成', startDate: '2026-11-10', endDate: '2026-11-10' },
    { userId: userA.id, title: '读书笔记', content: '周报相关素材', typeLevel1: '学习', status: '进行中', startDate: '2026-11-20' },
    { userId: userB.id, title: 'B的私事', content: 'B自己的安排', typeLevel1: '个人', status: '进行中', startDate: '2026-11-15' }
  ]);
});

afterAll(async () => {
  await sequelize.close();
});

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  console.log.mockRestore();
});

describe('创建事件', () => {
  it('创建成功返回完整字段且写入数据库', async () => {
    const res = await createEventViaApi(tokenA, { title: '新事件', endDate: null });

    expect(res.status).toBe(200);
    expect(res.body.title).toBe('新事件');
    expect(res.body.status).toBe('进行中');
    expect(res.body.type.level1).toBe('工作');

    const saved = await Event.findOne({ where: { title: '新事件' } });
    expect(saved.userId).toBe(userA.id);
    expect(saved.endDate).toBeNull();
  });

  it('结束日期早于开始日期返回 400', async () => {
    const res = await createEventViaApi(tokenA, {
      startDate: '2026-11-10',
      endDate: '2026-11-01'
    });
    expect(res.status).toBe(400);
  });

  it('缺少开始日期返回 400', async () => {
    const res = await createEventViaApi(tokenA, { startDate: undefined });
    expect(res.status).toBe(400);
  });

  it('非法状态返回 400', async () => {
    const res = await createEventViaApi(tokenA, { status: '随便' });
    expect(res.status).toBe(400);
  });

  it('超长标题返回 400', async () => {
    const res = await createEventViaApi(tokenA, { title: '标'.repeat(101) });
    expect(res.status).toBe(400);
  });
});

describe('事件列表与筛选', () => {
  it('列表只返回当前用户自己的事件', async () => {
    const res = await request(app)
      .get('/api/events')
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    // 基准 3 条 + 前面用例可能创建的事件，总数不低于 3
    expect(res.body.total).toBeGreaterThanOrEqual(3);
    const titles = res.body.events.map((e) => e.title);
    expect(titles).toContain('写周报');
    expect(titles).toContain('聚餐');
    expect(titles).toContain('读书笔记');
    expect(titles).not.toContain('B的私事');
  });

  it('按状态筛选', async () => {
    const res = await request(app)
      .get('/api/events')
      .query({ status: '已完成' })
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.body.total).toBe(1);
    expect(res.body.events[0].title).toBe('聚餐');
  });

  it('按关键词搜索标题与内容', async () => {
    const res = await request(app)
      .get('/api/events')
      .query({ keyword: '周报' })
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.body.total).toBe(2);
    const titles = res.body.events.map((e) => e.title).sort();
    expect(titles).toEqual(['写周报', '读书笔记']);
  });

  it('分页参数生效（第 2 页与第 1 页内容衔接且不重叠）', async () => {
    const first = await request(app)
      .get('/api/events')
      .query({ page: 1, pageSize: 2 })
      .set('Authorization', `Bearer ${tokenA}`);
    const second = await request(app)
      .get('/api/events')
      .query({ page: 2, pageSize: 2 })
      .set('Authorization', `Bearer ${tokenA}`);

    expect(first.body.total).toBe(second.body.total);
    expect(first.body.events.length).toBe(2);
    expect(second.body.events.length).toBe(first.body.total - 2);
    const page1Ids = first.body.events.map((e) => e.id);
    second.body.events.forEach((e) => expect(page1Ids).not.toContain(e.id));
  });

  it('无 token 访问列表返回 401', async () => {
    const res = await request(app).get('/api/events');
    expect(res.status).toBe(401);
  });
});

describe('事件详情与跨用户隔离', () => {
  it('B 访问 A 的事件详情返回 404', async () => {
    const aEvent = await Event.findOne({ where: { title: '写周报' } });

    const res = await request(app)
      .get(`/api/events/${aEvent.id}`)
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(404);
  });

  it('B 编辑 A 的事件返回 404 且数据不受影响', async () => {
    const aEvent = await Event.findOne({ where: { title: '写周报' } });

    const res = await request(app)
      .put(`/api/events/${aEvent.id}`)
      .send(buildEvent({ title: '被篡改', status: '已完成' }))
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(404);
    const after = await Event.findByPk(aEvent.id);
    expect(after.title).toBe('写周报');
    expect(after.status).toBe('进行中');
  });

  it('B 删除 A 的事件返回 404 且事件仍在', async () => {
    const aEvent = await Event.findOne({ where: { title: '写周报' } });

    const res = await request(app)
      .delete(`/api/events/${aEvent.id}`)
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(404);
    expect(await Event.findByPk(aEvent.id)).not.toBeNull();
  });
});

describe('编辑事件', () => {
  it('编辑成功且写入数据库', async () => {
    const created = await createEventViaApi(tokenA, { title: '待编辑', status: '进行中' });

    const res = await request(app)
      .put(`/api/events/${created.body.id}`)
      .send(buildEvent({ title: '已编辑', status: '已完成', startDate: '2026-11-05' }))
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    expect(res.body.title).toBe('已编辑');
    expect(res.body.status).toBe('已完成');
    const after = await Event.findByPk(created.body.id);
    expect(after.status).toBe('已完成');
    expect(after.startDate).toBe('2026-11-05');
  });

  it('编辑时日期倒置返回 400', async () => {
    const created = await createEventViaApi(tokenA, { title: '日期校验目标' });

    const res = await request(app)
      .put(`/api/events/${created.body.id}`)
      .send(buildEvent({ title: '日期校验目标', startDate: '2026-12-01', endDate: '2026-11-01' }))
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(400);
  });

  it('编辑不存在的事件返回 404', async () => {
    const res = await request(app)
      .put('/api/events/999999')
      .send(buildEvent())
      .set('Authorization', `Bearer ${tokenA}`);
    expect(res.status).toBe(404);
  });
});

describe('删除与批量删除', () => {
  it('删除自己的事件成功', async () => {
    const created = await createEventViaApi(tokenA, { title: '待删除' });

    const res = await request(app)
      .delete(`/api/events/${created.body.id}`)
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    expect(await Event.findByPk(created.body.id)).toBeNull();
  });

  it('批量删除混合自己与他人的 id：只删自己的，他人数据完好', async () => {
    const mine = await createEventViaApi(tokenA, { title: '批量删-我的' });
    const bEvent = await Event.findOne({ where: { title: 'B的私事' } });

    const res = await request(app)
      .post('/api/events/batch-delete')
      .send({ ids: [mine.body.id, bEvent.id] })
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    expect(await Event.findByPk(mine.body.id)).toBeNull();
    expect(await Event.findByPk(bEvent.id)).not.toBeNull();
  });

  it('批量删除参数非数组返回 400', async () => {
    const res = await request(app)
      .post('/api/events/batch-delete')
      .send({ ids: 'not-an-array' })
      .set('Authorization', `Bearer ${tokenA}`);
    expect(res.status).toBe(400);
  });
});

describe('事件分类关联与导出', () => {
  it('创建事件携带 categoryId 时自动填充三级类型', async () => {
    const l1 = await Category.create({ name: '工作类目', level: 1, parentId: null, sortOrder: 9 });
    const l2 = await Category.create({ name: '写作类目', level: 2, parentId: l1.id, sortOrder: 1 });

    const res = await createEventViaApi(tokenA, { title: '分类事件', categoryId: l2.id, type: null });

    expect(res.status).toBe(200);
    expect(res.body.type.level1).toBe('工作类目');
    expect(res.body.type.level2).toBe('写作类目');
    expect(res.body.categoryId).toBe(l2.id);
  });

  it('详情返回 fileMeta（文件 ID 与 URL 对应关系）', async () => {
    const fileUrl = `https://r2.example.com/events/${Date.now()}.jpg`;
    await File.create({ userId: userA.id, hash: `a`.repeat(64), url: fileUrl, key: `events/${Date.now()}.jpg`, size: 1024, filename: 'a.jpg' });
    const created = await createEventViaApi(tokenA, { title: '带附件事件', files: [fileUrl] });

    const res = await request(app)
      .get(`/api/events/${created.body.id}`)
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    expect(res.body.fileMeta.length).toBe(1);
    expect(res.body.fileMeta[0].url).toBe(fileUrl);
    expect(res.body.fileMeta[0].id).toBeTruthy();
  });

  it('Excel 导出返回 xlsx 响应', async () => {
    // xlsx 是二进制响应，supertest 默认按 JSON 解析会得到空对象，
    // 需开启 buffer 并用自定义解析器把响应体收集为 Buffer
    const res = await request(app)
      .get('/api/events/export')
      .query({ keyword: '周报' })
      .set('Authorization', `Bearer ${tokenA}`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.headers['content-disposition']).toContain('.xlsx');
    expect(res.body.length).toBeGreaterThan(0);

    // 进一步验证导出内容确实是合法的 xlsx 且包含目标事件
    const wb = XLSX.read(res.body, { type: 'buffer' });
    const sheet = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
    expect(sheet.length).toBeGreaterThan(0);
    expect(JSON.stringify(sheet)).toContain('周报');
  });
});
