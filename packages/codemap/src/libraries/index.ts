import { convex } from "./convex"
import { django } from "./django"
import { drizzle } from "./drizzle"
import type { Library } from "./library"
import { mongoose } from "./mongoose"
import { sequelize } from "./sequelize"
import { sqlalchemy } from "./sqlalchemy"
import { typeorm } from "./typeorm"

export const LIBRARIES: Library[] = [
  convex,
  django,
  drizzle,
  mongoose,
  sequelize,
  sqlalchemy,
  typeorm,
]
export { sqlEngine } from "./library"
export type { Engine, Library, Ref, TableClaim, Unreadable } from "./library"
