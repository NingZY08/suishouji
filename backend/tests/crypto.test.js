// crypto.js 读取环境变量中的加密密钥；测试进程需先加载 backend/.env
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { encrypt, decrypt } = require('../utils/crypto');

const ORIGINAL_KEY = process.env.AI_ENCRYPT_KEY;
const ALT_KEY = ORIGINAL_KEY
  ? ORIGINAL_KEY.slice(0, 62) + (ORIGINAL_KEY.endsWith('ab') ? 'cd' : 'ab')
  : 'ab'.repeat(32);

afterEach(() => {
  process.env.AI_ENCRYPT_KEY = ORIGINAL_KEY;
});

describe('AI 配置 Key 加解密', () => {
  it('加密后解密还原明文（英文）', () => {
    const cipher = encrypt('sk-test-123456');
    expect(decrypt(cipher)).toBe('sk-test-123456');
  });

  it('加密后解密还原明文（中文与特殊字符）', () => {
    const plain = 'sk-密钥ABC!@#$/+==';
    expect(decrypt(encrypt(plain))).toBe(plain);
  });

  it('密文格式为 iv:tag:data 三段 hex', () => {
    const [iv, tag, data] = encrypt('sk-test').split(':');
    expect(iv).toMatch(/^[0-9a-f]{24}$/);
    expect(tag).toMatch(/^[0-9a-f]{32}$/);
    expect(data.length).toBeGreaterThan(0);
    expect(data).toMatch(/^[0-9a-f]+$/);
  });

  it('同一明文两次加密产生不同密文（随机 IV）', () => {
    expect(encrypt('same')).not.toBe(encrypt('same'));
  });

  it('篡改密文后解密失败抛错（完整性校验）', () => {
    const cipher = encrypt('sk-test');
    const parts = cipher.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2].slice(0, -2)}ff`;
    expect(() => decrypt(tampered)).toThrow();
  });

  it('用另一把密钥加密的数据无法解密', () => {
    try {
      process.env.AI_ENCRYPT_KEY = ALT_KEY;
      const cipherFromOtherKey = encrypt('sk-secret');
      process.env.AI_ENCRYPT_KEY = ORIGINAL_KEY;
      expect(() => decrypt(cipherFromOtherKey)).toThrow();
    } finally {
      process.env.AI_ENCRYPT_KEY = ORIGINAL_KEY;
    }
  });

  it('未设置 AI_ENCRYPT_KEY 时加密抛错', () => {
    try {
      delete process.env.AI_ENCRYPT_KEY;
      expect(() => encrypt('sk-test')).toThrow('AI_ENCRYPT_KEY is not set');
    } finally {
      process.env.AI_ENCRYPT_KEY = ORIGINAL_KEY;
    }
  });

  it('非法密文格式抛错', () => {
    expect(() => decrypt('not-a-cipher')).toThrow();
  });
});
