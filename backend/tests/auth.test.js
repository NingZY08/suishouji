const request = require('supertest');
const app = require('../app');
const sequelize = require('../config/database');
const { User } = require('../models');
const { createUser, login, makeToken, TEST_PASSWORD } = require('./helpers');

beforeAll(async () => {
  await sequelize.sync({ force: true });
});

afterAll(async () => {
  await sequelize.close();
});

describe('注册与登录', () => {
  it('注册成功返回 201', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        username: `reg_${Date.now()}`,
        email: `reg_${Date.now()}@t.com`,
        password: TEST_PASSWORD
      });
    expect(res.status).toBe(201);
  });

  it('重复邮箱注册返回 400', async () => {
    const user = await createUser();
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'another', email: user.email, password: TEST_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('邮箱已被注册');
  });

  it('登录成功返回 token 且角色为 user', async () => {
    const user = await createUser();
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: TEST_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.role).toBe('user');
    expect(res.body.user.email).toBe(user.email);
  });

  it('错误密码登录返回 401', async () => {
    const user = await createUser();
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: 'WrongPassword!' });
    expect(res.status).toBe(401);
  });

  it('不存在的邮箱登录返回 401', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ghost@t.com', password: TEST_PASSWORD });
    expect(res.status).toBe(401);
  });
});

describe('注册输入校验', () => {
  it('缺少密码返回 400 而非 500', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'no_pass_user', email: `nopass_${Date.now()}@t.com` });
    expect(res.status).toBe(400);
  });

  it('密码过短返回 400', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'short_pass', email: `short_${Date.now()}@t.com`, password: '123' });
    expect(res.status).toBe(400);
  });

  it('缺少用户名返回 400', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: `nouname_${Date.now()}@t.com`, password: TEST_PASSWORD });
    expect(res.status).toBe(400);
  });

  it('非法邮箱格式返回 400', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'badmail', email: 'not-an-email', password: TEST_PASSWORD });
    expect(res.status).toBe(400);
  });
});

describe('用户资料与改密码', () => {
  it('修改资料并设置新密码后：新密码可登录、旧密码失效', async () => {
    const user = await createUser();
    const { token } = await login(user.email);

    const res = await request(app)
      .put('/api/user/profile')
      .send({ username: user.username, password: 'Changed789' })
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);

    const oldLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: TEST_PASSWORD });
    expect(oldLogin.status).toBe(401);

    const newLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: 'Changed789' });
    expect(newLogin.status).toBe(200);
  });

  it('修改资料时提交过短密码返回 400', async () => {
    const user = await createUser();
    const { token } = await login(user.email);

    const res = await request(app)
      .put('/api/user/profile')
      .send({ username: user.username, password: '123' })
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });

  it('现状固化：用户自改密码后旧 token 仍有效（自改密码暂不踢下线）', async () => {
    // TODO: 若实现「自改密码也递增 tokenVersion」，此用例应改为期望 401
    const user = await createUser();
    const { token } = await login(user.email);

    await request(app)
      .put('/api/user/profile')
      .send({ username: user.username, password: 'Changed789' })
      .set('Authorization', `Bearer ${token}`);

    const stillValid = await request(app)
      .get('/api/user/profile')
      .set('Authorization', `Bearer ${token}`);
    expect(stillValid.status).toBe(200);
  });
});

describe('token 版本校验与兼容', () => {
  it('无 token 访问受保护接口返回 401', async () => {
    const res = await request(app).get('/api/user/profile');
    expect(res.status).toBe(401);
  });

  it('伪造 token 返回 401', async () => {
    const res = await request(app)
      .get('/api/user/profile')
      .set('Authorization', 'Bearer garbage-token');
    expect(res.status).toBe(401);
  });

  it('存量 token（无 tv 字段）且用户 tokenVersion 为 0 时正常通过', async () => {
    const user = await createUser();
    const legacyToken = makeToken(user, { withTv: false });

    const res = await request(app)
      .get('/api/user/profile')
      .set('Authorization', `Bearer ${legacyToken}`);
    expect(res.status).toBe(200);
  });

  it('存量 token（无 tv 字段）但用户已升级到 tokenVersion=1 时被拦截', async () => {
    const user = await createUser();
    const legacyToken = makeToken(user, { withTv: false });
    await user.increment('tokenVersion');

    const res = await request(app)
      .get('/api/user/profile')
      .set('Authorization', `Bearer ${legacyToken}`);
    expect(res.status).toBe(401);
    expect(res.body.message).toBe('登录状态已失效，请重新登录');
  });
});
