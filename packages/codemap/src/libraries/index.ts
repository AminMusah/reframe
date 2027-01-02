import { convex } from "./convex"
import { drizzle } from "./drizzle"
import type { Library } from "./library"
import { mongoose } from "./mongoose"

export const LIBRARIES: Library[] = [convex, drizzle, mongoose]
export type { Library, Ref, TableClaim, Unreadable } from "./library"
