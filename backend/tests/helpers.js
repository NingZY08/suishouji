const request = require('supertest');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const app = require('../app');
const { User } = require('../models');

const TEST_PASSWORD = 'Test123456';

async function createUser({ username, email, role = 'user' } = {}) {
  // 用户名控制在 20 字符内，满足接口校验规则
  const suffix = `${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 1000)}`;
  return User.create({
    username: username || `u_${suffix}`,
    email: email || `test_${suffix}@example.com`,
    password: await bcrypt.hash(TEST_PASSWORD, 4),
    role
  });
}

const createAdmin = (opts = {}) => createUser({ ...opts, role: 'admin' });

async function login(email, password = TEST_PASSWORD) {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ email, password });
  if (res.status !== 200) {
    throw new Error(`登录失败: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { token: res.body.token, user: res.body.user };
}

// 直接签发 token（用于测试兼容性场景）
function makeToken(user, { withTv = true } = {}) {
  const payload = { userId: user.id, email: user.email };
  if (withTv) payload.tv = user.tokenVersion;
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '24h' });
}

module.exports = { createUser, createAdmin, login, makeToken, TEST_PASSWORD };
