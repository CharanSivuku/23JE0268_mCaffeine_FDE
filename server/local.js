// Local development only. On Vercel, api/index.js exports the app and no server is started.
import app from './app.js';
import { config } from './config/env.js';

app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}`);
});
