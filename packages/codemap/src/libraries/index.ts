import { convex } from "./convex"
import { doctrine, jpa, springMongo } from "./jpa"
import { django } from "./django"
import { drizzle } from "./drizzle"
import { efcore } from "./efcore"
import { eloquent } from "./eloquent"
import { gorm, goSql } from "./gorm"
import { xorm } from "./xorm"
import type { Library } from "./library"
import { mongoose } from "./mongoose"
import { rails } from "./rails"
import { sequelize } from "./sequelize"
import { sqlalchemy } from "./sqlalchemy"
import { typeorm } from "./typeorm"

export const LIBRARIES: Library[] = [
  convex,
  django,
  doctrine,
  drizzle,
  efcore,
  eloquent,
  gorm,
  xorm,
  goSql,
  jpa,
  mongoose,
  rails,
  sequelize,
  springMongo,
  sqlalchemy,
  typeorm,
]
export { sqlEngine } from "./library"
export type { Engine, Library, Ref, TableClaim, Unreadable } from "./library"
