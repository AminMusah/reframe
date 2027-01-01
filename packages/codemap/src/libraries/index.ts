import { convex } from "./convex"
import { drizzle } from "./drizzle"
import type { Library } from "./library"
import { mongoose } from "./mongoose"
import { sequelize } from "./sequelize"
import { typeorm } from "./typeorm"

export const LIBRARIES: Library[] = [
  convex,
  drizzle,
  mongoose,
  sequelize,
  typeorm,
]
export { sqlEngine } from "./library"
export type { Engine, Library, Ref, TableClaim, Unreadable } from "./library"
