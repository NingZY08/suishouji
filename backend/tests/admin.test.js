const request = require('supertest');
const app = require('../app');
const sequelize = require('../config/database');
const { User } = require('../models');
const { createUser, createAdmin, login, TEST_PASSWORD } = require('./helpers');

beforeAll(async () => {
  await sequelize.sync({ force: true });
});

afterAll(async () => {
  await sequelize.close();
});

describe('admin 接口认证门槛', () => {
  it('普通用户访问管理接口返回 403', async () => {
    const user = await createUser();
    const { token } = await login(user.email);

    const res = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(403);
  });

  it('无 token 访问管理接口返回 401', async () => {
    const res = await request(app).get('/api/admin/users');
    expect(res.status).toBe(401);
  });

  it('伪造 token 访问管理接口返回 401', async () => {
    const res = await request(app)
      .get('/api/admin/users')
      .set('Authorization', 'Bearer not-a-real-jwt');
    expect(res.status).toBe(401);
  });
});

describe('admin 用户列表', () => {
  it('admin 访问用户列表返回 200 且结构完整', async () => {
    const admin = await createAdmin();
    const { token } = await login(admin.email);

    const res = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('users');
    expect(res.body).toHaveProperty('total');
    expect(Array.isArray(res.body.users)).toBe(true);
    expect(res.body.users.length).toBeGreaterThanOrEqual(1);
    // 不应泄露密码哈希
    expect(res.body.users[0]).not.toHaveProperty('password');
  });

  it('admin 按关键词搜索只返回匹配用户', async () => {
    const admin = await createAdmin();
    const marker = `needle_${Date.now()}`;
    await createUser({ username: `${marker}_a`, email: `${marker}_a@t.com` });
    const { token } = await login(admin.email);

    const res = await request(app)
      .get('/api/admin/users')
      .query({ keyword: marker })
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.users[0].username).toContain(marker);
  });
});

describe('admin 编辑用户资料', () => {
  it('查询不存在的用户返回 404', async () => {
    const admin = await createAdmin();
    const { token } = await login(admin.email);

    const res = await request(app)
      .get('/api/admin/users/999999')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(404);
  });

  it('admin 试图编辑另一个 admin 返回 403', async () => {
    const admin = await createAdmin();
    const otherAdmin = await createAdmin();
    const { token } = await login(admin.email);

    const res = await request(app)
      .put(`/api/admin/users/${otherAdmin.id}`)
      .send({ username: 'hacked', email: 'hacked@t.com' })
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(403);
    expect(res.body.message).toBe('仅可管理普通用户');
  });

  it('admin 编辑普通用户成功且写入数据库', async () => {
    const admin = await createAdmin();
    const target = await createUser();
    const { token } = await login(admin.email);

    const res = await request(app)
      .put(`/api/admin/users/${target.id}`)
      .send({ username: 'renamed_user', email: 'renamed@t.com' })
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    const after = await User.findByPk(target.id);
    expect(after.username).toBe('renamed_user');
    expect(after.email).toBe('renamed@t.com');
  });

  it('admin 编辑为已存在的用户名返回 400', async () => {
    const admin = await createAdmin();
    const target = await createUser();
    const other = await createUser();
    const { token } = await login(admin.email);

    const res = await request(app)
      .put(`/api/admin/users/${target.id}`)
      .send({ username: other.username, email: target.email })
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(400);
  });

  it('admin 提交非法用户名返回 400', async () => {
    const admin = await createAdmin();
    const target = await createUser();
    const { token } = await login(admin.email);

    const res = await request(app)
      .put(`/api/admin/users/${target.id}`)
      .send({ username: 'a', email: 'ok@t.com' })
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(400);
  });
});

describe('admin 重置密码', () => {
  it('admin 试图重置另一个 admin 的密码返回 403', async () => {
    const admin = await createAdmin();
    const otherAdmin = await createAdmin();
    const { token } = await login(admin.email);

    const res = await request(app)
      .put(`/api/admin/users/${otherAdmin.id}/password`)
      .send({ newPassword: 'NewPass123' })
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(403);
  });

  it('重置不存在的用户密码返回 404', async () => {
    const admin = await createAdmin();
    const { token } = await login(admin.email);

    const res = await request(app)
      .put('/api/admin/users/999999/password')
      .send({ newPassword: 'NewPass123' })
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(404);
  });

  it('重置密码过短返回 400', async () => {
    const admin = await createAdmin();
    const target = await createUser();
    const { token } = await login(admin.email);

    const res = await request(app)
      .put(`/api/admin/users/${target.id}/password`)
      .send({ newPassword: '123' })
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(400);
  });

  it('重置密码后：旧密码失效、新密码可登录、旧 token 被踢下线', async () => {
    const admin = await createAdmin();
    const target = await createUser();
    const { token: adminToken } = await login(admin.email);
    const { token: targetOldToken } = await login(target.email);

    const res = await request(app)
      .put(`/api/admin/users/${target.id}/password`)
      .send({ newPassword: 'BrandNew456' })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);

    // 旧 token 立即失效（tokenVersion +1 踢下线）
    const oldTokenCheck = await request(app)
      .get('/api/user/profile')
      .set('Authorization', `Bearer ${targetOldToken}`);
    expect(oldTokenCheck.status).toBe(401);

    // 旧密码无法登录
    const oldPasswordLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: target.email, password: TEST_PASSWORD });
    expect(oldPasswordLogin.status).toBe(401);

    // 新密码登录成功
    const newPasswordLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: target.email, password: 'BrandNew456' });
    expect(newPasswordLogin.status).toBe(200);
    expect(newPasswordLogin.body.user.role).toBe('user');
  });
});
