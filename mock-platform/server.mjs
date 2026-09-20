import { createPlatform } from './platform.mjs';

const port = Number(process.env.MOCK_PORT || 4100);
const app = await createPlatform({ port, quiet: false });
const url = await app.start();
console.log(`[mock-platform] listening on ${url}`);
console.log(`[mock-platform] 测试账号: demo / demo123`);
