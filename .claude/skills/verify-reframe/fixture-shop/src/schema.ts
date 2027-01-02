import { integer, pgTable, text } from "drizzle-orm/pg-core"

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
})

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  user_id: text("user_id").references(() => users.id),
  total: integer("total").notNull(),
})
