import { drizzle } from "drizzle-orm/node-postgres"
import express from "express"

import { orders } from "./schema"

const db = drizzle(process.env.DATABASE_URL!)
const app = express()
app.get("/orders", async (_, res) => res.json(await db.select().from(orders)))
app.listen(3000)
