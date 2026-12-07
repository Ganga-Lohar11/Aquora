import { initDatabase } from '../server/db/database.ts';
import { createApiApp } from '../server/appFactory.ts';

const db = initDatabase();
const app = createApiApp(db);

export default app;
