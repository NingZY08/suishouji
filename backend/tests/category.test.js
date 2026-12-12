// 分类模块测试：utils/category.js 纯函数 + /api/categories 路由
const request = require('supertest');
const app = require('../app');
const sequelize = require('../config/database');
const { Category, Event } = require('../models');
const {
  populateCategoryFields,
  findCategoryIdByType,
  createEventWithCategory,
  updateEventWithCategory,
  getCategoryTree,
  getCategoryPath
} = require('../utils/category');
const { createUser, login } = require('./helpers');

let token;

beforeAll(async () => {
  await sequelize.sync({ force: true });
  const user = await createUser({ username: 'cat_user' });
  token = (await login(user.email)).token;

  await Category.bulkCreate([
    { id: 11, name: '工作', level: 1, parentId: null, sortOrder: 1 },
    { id: 12, name: '生活', level: 1, parentId: null, sortOrder: 2 },
    { id: 21, name: '会议', level: 2, parentId: 11, sortOrder: 1 },
    { id: 22, name: '编码', level: 2, parentId: 11, sortOrder: 2 },
    { id: 31, name: '周会', level: 3, parentId: 21, sortOrder: 1 }
  ]);
});

afterAll(async () => {
  await sequelize.close();
});

describe('populateCategoryFields（按 categoryId 自动填充三级类型）', () => {
  const buildEvent = (categoryId) => Event.build({
    userId: 1, title: 'x', startDate: '2026-11-01', categoryId
  });

  it('一级分类：只填 typeLevel1', async () => {
    const event = await populateCategoryFields(buildEvent(11));
    expect(event.typeLevel1).toBe('工作');
    expect(event.typeLevel2).toBeNull();
    expect(event.typeLevel3).toBeNull();
  });

  it('二级分类：level1=父名、level2=自身', async () => {
    const event = await populateCategoryFields(buildEvent(22));
    expect(event.typeLevel1).toBe('工作');
    expect(event.typeLevel2).toBe('编码');
    expect(event.typeLevel3).toBeNull();
  });

  it('三级分类：完整路径三级全填', async () => {
    const event = await populateCategoryFields(buildEvent(31));
    expect(event.typeLevel1).toBe('工作');
    expect(event.typeLevel2).toBe('会议');
    expect(event.typeLevel3).toBe('周会');
  });

  it('无 categoryId 时三级全部清空', async () => {
    const event = buildEvent(null);
    event.typeLevel1 = '遗留';
    const result = await populateCategoryFields(event);
    expect(result.typeLevel1).toBeNull();
    expect(result.typeLevel2).toBeNull();
    expect(result.typeLevel3).toBeNull();
  });

  it('categoryId 不存在时保持原样不填充（真实行为固化）', async () => {
    const event = buildEvent(999999);
    const result = await populateCategoryFields(event);
    expect(result.typeLevel1).toBeUndefined();
  });
});

describe('findCategoryIdByType（按三级路径反查分类）', () => {
  it('完整三级路径命中三级分类', async () => {
    const id = await findCategoryIdByType({ level1: '工作', level2: '会议', level3: '周会' });
    expect(id).toBe(31);
  });

  it('两级路径命中二级分类', async () => {
    const id = await findCategoryIdByType({ level1: '工作', level2: '编码' });
    expect(id).toBe(22);
  });

  it('一级路径命中一级分类', async () => {
    const id = await findCategoryIdByType({ level1: '生活' });
    expect(id).toBe(12);
  });

  it('路径不匹配（父级对不上）返回 null', async () => {
    const id = await findCategoryIdByType({ level1: '生活', level2: '编码' });
    expect(id).toBeNull();
  });

  it('不存在的分类名返回 null', async () => {
    expect(await findCategoryIdByType({ level1: '不存在的分类' })).toBeNull();
  });

  it('type 为空或缺少 level1 返回 null', async () => {
    expect(await findCategoryIdByType(null)).toBeNull();
    expect(await findCategoryIdByType({})).toBeNull();
  });
});

describe('createEventWithCategory / updateEventWithCategory', () => {
  it('带 categoryId 创建事件时自动填充三级类型并保存', async () => {
    const event = await createEventWithCategory({
      userId: 1, title: '分类填充测试', startDate: '2026-11-01',
      status: '进行中', categoryId: 31, files: []
    });
    expect(event.id).toBeTruthy();
    expect(event.typeLevel1).toBe('工作');
    expect(event.typeLevel2).toBe('会议');
    expect(event.typeLevel3).toBe('周会');
  });

  it('更新事件的 categoryId 后三级类型随之更新', async () => {
    const event = await createEventWithCategory({
      userId: 1, title: '待换分类', startDate: '2026-11-02',
      status: '进行中', categoryId: 31, files: []
    });
    const updated = await updateEventWithCategory(event, { categoryId: 22 });
    expect(updated.typeLevel1).toBe('工作');
    expect(updated.typeLevel2).toBe('编码');
    expect(updated.typeLevel3).toBeNull();
  });
});

describe('getCategoryTree / getCategoryPath', () => {
  it('分类树只含一级分类且 children 嵌套按 sort 排序', async () => {
    const tree = await getCategoryTree();
    expect(tree.length).toBe(2);
    expect(tree[0].name).toBe('工作');
    expect(tree[1].name).toBe('生活');
    const workChildren = tree[0].children;
    expect(workChildren.map((c) => c.name)).toEqual(['会议', '编码']);
    expect(workChildren[0].children[0].name).toBe('周会');
  });

  it('getCategoryPath 返回三级分类完整祖先链', async () => {
    const path = await getCategoryPath(31);
    expect(path).toEqual({ level1: '工作', level2: '会议', level3: '周会' });
  });

  it('getCategoryPath 处理一级分类与空 id', async () => {
    expect(await getCategoryPath(12)).toEqual({ level1: '生活', level2: null, level3: null });
    expect(await getCategoryPath(null)).toEqual({ level1: null, level2: null, level3: null });
    expect(await getCategoryPath(999999)).toEqual({ level1: null, level2: null, level3: null });
  });
});

describe('/api/categories 路由', () => {
  it('GET 树形列表需登录', async () => {
    const res = await request(app).get('/api/categories');
    expect(res.status).toBe(401);
  });

  it('GET 树形列表返回嵌套结构', async () => {
    const res = await request(app)
      .get('/api/categories')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body[0].children.length).toBe(2);
    expect(res.body[0].children[0].children[0].name).toBe('周会');
  });

  it('GET 详情成功与 404', async () => {
    const ok = await request(app).get('/api/categories/11').set('Authorization', `Bearer ${token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.name).toBe('工作');

    const missing = await request(app).get('/api/categories/999999').set('Authorization', `Bearer ${token}`);
    expect(missing.status).toBe(404);
  });

  it('POST 创建一级分类成功', async () => {
    const res = await request(app)
      .post('/api/categories')
      .send({ name: '学习', level: 1, sortOrder: 3 })
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(201);
    expect(res.body.level).toBe(1);
  });

  it('POST 创建二级分类需指定级别正确的父分类', async () => {
    const ok = await request(app)
      .post('/api/categories')
      .send({ name: '复盘', level: 2, parentId: 11 })
      .set('Authorization', `Bearer ${token}`);
    expect(ok.status).toBe(201);

    const noParent = await request(app)
      .post('/api/categories')
      .send({ name: '孤儿分类', level: 2 })
      .set('Authorization', `Bearer ${token}`);
    expect(noParent.status).toBe(400);

    const wrongLevel = await request(app)
      .post('/api/categories')
      .send({ name: '错级分类', level: 2, parentId: 21 })
      .set('Authorization', `Bearer ${token}`);
    expect(wrongLevel.status).toBe(400);

    const ghostParent = await request(app)
      .post('/api/categories')
      .send({ name: '幽灵父级', level: 2, parentId: 999999 })
      .set('Authorization', `Bearer ${token}`);
    expect(ghostParent.status).toBe(400);
  });

  it('POST 校验失败返回 400（非法 level）', async () => {
    const res = await request(app)
      .post('/api/categories')
      .send({ name: '非法级别', level: 4 })
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });

  it('PUT 更新名称与排序', async () => {
    const res = await request(app)
      .put('/api/categories/31')
      .send({ name: '晨会', sortOrder: 5 })
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('晨会');
    expect(res.body.sortOrder).toBe(5);
  });

  it('DELETE 有子分类时拒绝删除', async () => {
    const res = await request(app)
      .delete('/api/categories/21')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
    expect(await Category.findByPk(31)).not.toBeNull();
  });

  it('DELETE 叶子分类成功', async () => {
    const leaf = await request(app)
      .post('/api/categories')
      .send({ name: '临时分类', level: 1 })
      .set('Authorization', `Bearer ${token}`);

    const res = await request(app)
      .delete(`/api/categories/${leaf.body.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(await Category.findByPk(leaf.body.id)).toBeNull();
  });
});
