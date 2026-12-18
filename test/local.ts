import { demo } from './demo.ts';
import { runtime } from './support.ts';
const app = await runtime();
await demo(app);
console.log('CueLoop • ephemeral local D1', String(await app.mf.ready));
console.log('Human PIN', app.pin);
console.log('alpha PAT', app.pats.alpha);
process.once('SIGINT', async () => {
  await app.close();
});
