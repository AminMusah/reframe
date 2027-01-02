import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, expect, test, vi } from "vitest"

import { examine } from "../corpus/generated"

// Each test starts git about ten times, which is slow on a busy machine.
vi.setConfig({ testTimeout: 60_000 })

const folders: string[] = []
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true })
})

/** A project as the corpus downloads it: a folder at one commit. */
function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "codemap-exam-"))
  folders.push(dir)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "core.autocrlf=false", ...args])
  git("init", "-q")
  git("add", "-A")
  const me = ["-c", "user.name=x", "-c", "user.email=x@example.com"]
  git(...me, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x")
  return dir
}

const snapshot = (...tables: string[]) =>
  JSON.stringify({
    tables: Object.fromEntries(
      tables.map((name) => [`public.${name}`, { name }])
    ),
  })
const migration = (table: string) =>
  `class Make < ActiveRecord::Migration[7.0]\n  def change\n    create_table :${table} do |t|\n      t.string :a\n    end\n  end\nend\n`

/** `seen` is in the project's code, `hidden` only in the generated file. */
test.each<[string, Record<string, string>]>([
  [
    "Rails",
    {
      Gemfile: 'gem "rails"\ngem "pg"\n',
      "db/migrate/20240101000000_make.rb": migration("seen"),
      "db/schema.rb":
        'ActiveRecord::Schema[7.0].define(version: 1) do\n  create_table "seen" do |t|\n    t.string "a"\n  end\n  create_table "hidden" do |t|\n    t.string "a"\n  end\nend\n',
    },
  ],
  [
    "Drizzle",
    {
      "package.json": '{ "dependencies": { "drizzle-orm": "1", "pg": "1" } }',
      "schema.ts":
        'import { pgTable, text } from "drizzle-orm/pg-core"; export const seen = pgTable("seen", { a: text() })',
      "drizzle/meta/0009_snapshot.json": snapshot("seen", "dropped"),
      "drizzle/meta/0010_snapshot.json": snapshot("seen", "hidden"),
      "drizzle/meta/_journal.json": "{}",
      "drizzle/0010_add.sql": 'CREATE TABLE "hidden" ("a" text);',
    },
  ],
  [
    "EF Core",
    {
      "Shop.csproj":
        '<Project><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" /></ItemGroup></Project>',
      "Db.cs":
        "using Microsoft.EntityFrameworkCore; public class Item { public int Id { get; set; } } public class Db : DbContext { public DbSet<Item> seen { get; set; } }",
      "Migrations/DbModelSnapshot.cs":
        'b.ToTable("seen"); b.ToTable("hidden", "shop"); b.ToTable((string)null);',
      "Migrations/1_Make.Designer.cs": 'b.ToTable("hidden");',
    },
  ],
])("the scanner never sees the answers of %s", async (_, files) => {
  const dir = project(files)
  const { score } = await examine(dir, "x")
  expect(Object.keys(score.found)).toEqual(["seen"])
  expect(score.missed).toEqual(["hidden"])
  // The folder stays in the cache: a second run has to ask the same.
  expect((await examine(dir, "x")).score).toEqual(score)
})

test("a project without a generated list proves nothing", async () => {
  const dir = project({ "package.json": "{}" })
  await expect(examine(dir, "x")).rejects.toThrow("No generated list")
})
