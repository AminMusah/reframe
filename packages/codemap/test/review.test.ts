import { beforeAll, describe, expect, test } from "vitest"

import { scan } from "../src/scan"
import { loadLanguages } from "../src/syntax"

/** What reviews found by trying to break the scanner, each once. */

beforeAll(() => loadLanguages(["a.py", "a.cs", "a.go", "a.php"]))

type Files = Record<string, string>
const look = (files: Files) => {
  const m = scan(new Map(Object.entries(files)), "shop")
  const name = new Map(m.nodes.map((n) => [n.id, n.name]))
  const tables = m.nodes.filter((n) => n.kind === "table")
  return {
    map: m,
    tables: Object.fromEntries(
      tables.map((n) => [n.name, n.fields?.map((f) => f.name).join(" ")])
    ),
    refs: m.edges
      .filter((e) => e.kind === "ref")
      .map((e) => `${name.get(e.from)} → ${name.get(e.to)}`)
      .sort(),
    gaps: m.gaps.map((g) => g.says).join("\n"),
  }
}
const js = (source: string | Files, deps = ["mongoose"]) =>
  look({
    "package.json": JSON.stringify({
      name: "shop",
      dependencies: Object.fromEntries(deps.map((d) => [d, "1"])),
      scripts: { start: "node src/main.js" },
    }),
    ...(typeof source === "string" ? { "src/main.js": source } : source),
  })
const alchemy = (source: string, more: Files = {}) =>
  look({
    "requirements.txt": "sqlalchemy\npsycopg2",
    "main.py": `from sqlalchemy import *\nfrom sqlalchemy.orm import *\nengine = create_engine("postgresql://x")\n${source}`,
    ...more,
  })
const django = (files: Files) =>
  look({
    "requirements.txt": "django\npsycopg2",
    "manage.py": "import django",
    ...files,
  })
const models = "from django.db import models\n"

describe("a name that is made from itself", () => {
  test.each([
    "def f(a):\n    for key in a:\n        key = key.strip()",
    'with open("x") as fh:\n    fh = fh.read()',
    "def f(a):\n    b = a.x()\n    a = b.y()\n    b = a.z()\n    a.go()",
  ])("Python: %s", (source) => {
    expect(alchemy(source).gaps).toBe(
      "The code uses PostgreSQL, but no tables were found. They are probably defined in a way Reframe cannot read."
    )
  })
  test.each([
    "function f(){ let x; x = x.next(); x.go() }",
    "function f(a){ for (var p in a) { var p = p.trim(); p.go() } }",
    "function f(){ let a, b; a = b.x(); b = a.y(); a.go(); b.go() }",
  ])("JavaScript: %s", (source) => {
    const m = js(
      `${source}\nconst { model, Schema } = require("mongoose"); model("A", new Schema({ x: String }))`
    )
    expect(m.tables).toEqual({ A: "x" })
  })
})

describe("SQLAlchemy", () => {
  const user =
    'class User(Base):\n  __tablename__ = "users"\n  id = Column(Integer, primary_key=True)\n'
  test.each([
    "from sqlalchemy.orm import declarative_base\nBase = declarative_base()",
    "from sqlalchemy.ext.declarative import declarative_base\nclass Own: pass\nBase = declarative_base(cls=Own)",
    "Base = registry().generate_base()",
    "class Base(DeclarativeBase): pass",
  ])("%s", (base) => {
    const m = alchemy("from models import User", {
      "db.py": `from sqlalchemy.orm import *\n${base}`,
      "models.py": `from sqlalchemy import *\nfrom db import Base\n${user}`,
    })
    expect(m.tables).toEqual({ users: "id" })
    expect(m.gaps).toBe("")
  })

  test("a mapped class, and a base that cannot be followed", () => {
    const m = alchemy(
      `reg = registry()\n@reg.mapped\n${user.replace("(Base)", "")}@as_declarative()\nclass Old: pass`
    )
    expect(m.tables).toEqual({ users: "id" })
    expect(m.gaps).toContain("the tables built on Old")
  })

  test("one table for several classes, and one for each", () => {
    const m = alchemy(`Base = declarative_base()
class Boss(Emp):
  bonus = Column(Integer)
class Emp(Base):
  __tablename__ = "emp"
  id = Column(Integer, primary_key=True)
  name = Column(String)
class Guest(Emp):
  __tablename__ = "guest"
  id = Column(ForeignKey("emp.id"), primary_key=True)
  until = Column(Date)`)
    expect(m.tables).toEqual({ emp: "id name bonus", guest: "id until" })
    expect(m.refs).toEqual(["guest → emp"])
  })

  test("Flask-SQLAlchemy goes by the key", () => {
    const m = look({
      "requirements.txt": "flask-sqlalchemy\npsycopg2",
      "app.py": `from flask_sqlalchemy import SQLAlchemy
db = SQLAlchemy()
class Challenge(db.Model):
  id = db.Column(db.Integer, primary_key=True)
class DynamicChallenge(Challenge):
  id = db.Column(db.Integer, db.ForeignKey("challenge.id"), primary_key=True)
  decay = db.Column(db.Integer)
class Admins(Challenge):
  __tablename__ = "admins"
  level = db.Column(db.Integer)`,
    })
    expect(m.tables).toEqual({
      challenge: "id level",
      dynamic_challenge: "id decay",
    })
  })

  test("declared_attr, deferred, if, and columns put together elsewhere", () => {
    const m = alchemy(`class Base(DeclarativeBase):
  @declared_attr
  def __tablename__(cls):
    return cls.__name__.lower() + "s"
class Owned:
  @declared_attr
  def user_id(cls):
    return Column(ForeignKey("users.id"))
class User(Base):
  id = Column(Integer, primary_key=True)
class Post(Owned, Base):
  id = Column(Integer, primary_key=True)
  text = deferred(Column(Text))
  if True:
    a = b = Column(Integer)
t = Table("joined", MetaData(), Column("x", Integer), *common)`)
    expect(m.tables).toEqual({
      users: "id",
      posts: "user_id id text a b",
      joined: "x",
    })
    expect(m.refs).toEqual(["posts → users"])
    expect(m.gaps).toContain("joined may have more fields")
  })

  test("a base from another package is said", () => {
    const m = alchemy(`from fastapi_users.db import SQLAlchemyBaseUserTableUUID
Base = declarative_base()
class User(SQLAlchemyBaseUserTableUUID, Base):
  __tablename__ = "users"
  nick = Column(String)`)
    expect(m.tables).toEqual({ users: "nick" })
    expect(m.gaps).toContain("users may have more fields")
  })
})

describe("Django", () => {
  test("bases from other packages", () => {
    const m = django({
      "blog/models.py": `${models}from model_utils.models import TimeStampedModel
from wagtail.models import Page
from strange import Thing
class Post(TimeStampedModel):
  title = models.CharField()
class Home(Page):
  intro = models.TextField()
class Odd(Thing):
  text = models.TextField()`,
    })
    expect(m.tables).toEqual({
      blog_post: "created modified title",
      blog_home: "intro",
    })
    expect(m.gaps).toMatch(/blog_home/)
    expect(m.gaps).toContain("the table of Odd")
  })

  test("references by app, by setting, by name, and through a helper", () => {
    const m = django({
      "settings.py": 'AUTH_USER_MODEL = "accounts.User"',
      "accounts/models.py": `${models}from django.contrib.auth.models import AbstractUser\nclass User(AbstractUser):\n  nick = models.CharField()`,
      "shop/models.py": `${models}class Category(models.Model):\n  x = models.IntegerField()`,
      "blog/apps.py":
        'from django.apps import AppConfig\nclass Blog(AppConfig):\n  name = "blog"\n  label = "news"',
      "blog/entities.py": `${models}from django.conf import settings
from django.contrib.contenttypes.fields import GenericForeignKey
def link(to):
  return models.ForeignKey(to, null=True)
class Category(models.Model):
  x = models.IntegerField()
class Post(models.Model):
  own = models.ForeignKey("Category")
  other = models.ForeignKey("shop.Category")
  author = models.ForeignKey(settings.AUTH_USER_MODEL)
  editor = models.ForeignKey(to="accounts.User")
  lead = link("shop.Category")
  any = GenericForeignKey("a", "b")
class Special(Post):
  extra = models.IntegerField()
class Hidden(models.Model):
  x = models.IntegerField()
  class Meta:
    db_table = make()`,
    })
    expect(m.tables).toMatchObject({
      news_category: "x",
      shop_category: "x",
      news_post: "own other author editor lead",
      news_special: "post_ptr extra",
    })
    expect(m.refs).toEqual([
      "news_post → accounts_user",
      "news_post → news_category",
      "news_post → shop_category",
      "news_special → news_post",
    ])
    expect(m.gaps).toContain("the name of the table of Hidden")
  })

  test("several databases: the first is where it starts", () => {
    const m = django({
      "shop/settings.py": `import os
DATABASES = {"default": {"ENGINE": "django.db.backends.sqlite3"}}
if os.getenv("DB") == "postgres":
  DATABASES = {"default": {"ENGINE": "django.db.backends.postgresql"}}`,
      "shop/models.py": `${models}class A(models.Model):\n  x = models.IntegerField()`,
    })
    const ids = m.map.nodes.map((n) => n.id)
    expect(ids).toContain("table:sqlite/shop_a")
    expect(ids).toContain("database:postgres")
    expect(m.gaps).toBe("")
  })
})

describe("answers do not depend on the order of the questions", () => {
  const files = {
    "src/p.js": 'export * from "./q"; export const t1 = String',
    "src/q.js": 'export * from "./p"; export const t2 = Number',
    "src/r.js": 'export * from "./q"',
  }
  const both = 'model("Both", new Schema({ ...P, ...R }))'
  const only = 'model("Only", new Schema({ ...R }))'
  test.each([[[both, only]], [[only, both]]])("%s", (lines) => {
    const head =
      'import { model, Schema } from "mongoose"; import * as P from "./p"; import * as R from "./r"\n'
    const m = js({ ...files, "src/main.js": head + lines.join("\n") })
    const sorted = (x?: string) => x?.split(" ").sort().join(" ")
    expect(sorted(m.tables.Both)).toBe("t1 t2")
    expect(sorted(m.tables.Only)).toBe("t1 t2")
  })

  test.each(["A B C X", "X C B A"])("choices in a circle: %s", (order) => {
    const m = js(`import { model, Schema } from "mongoose"
const o1 = { a: String }, o2 = { b: String }
const A = c ? B : o1, B = c ? A : o2, C = B, X = c ? A : C
${order
  .split(" ")
  .map((n) => `model("${n}", new Schema(${n}))`)
  .join("\n")}`)
    const sorted = Object.values(m.tables).map((x) =>
      x?.split(" ").sort().join(" ")
    )
    expect(sorted).toEqual(["a b", "a b", "a b", "a b"])
  })
})

describe("a library that is handed over", () => {
  test.each([
    "make({ table: pgTable })",
    "make([pgTable])",
    'pgTable.bind(null)("z", {})',
  ])("%s", (call) => {
    const m = js(`import { pgTable } from "drizzle-orm/pg-core"\n${call}`, [
      "drizzle-orm",
      "pg",
    ])
    expect(m.gaps).toContain("a table function handed to other code")
  })
  test.each([
    'class Db { constructor() { this.m = require("mongoose"); this.m.model("B", new S({ y: String })) } }',
    'import("mongoose").then(({ model }) => { model("B", new S({ y: String })) })',
  ])("%s", (source) => {
    const m = js(`import { model, Schema as S } from "mongoose"
model("A", new S({ x: String }))
${source}`)
    expect(m.tables).toEqual({ A: "x", B: "y" })
  })
})

describe("something that starts it somewhere else", () => {
  const files = {
    "src/main.js": "console.log(1)",
    "src/worker.js": 'const { Pool } = require("pg"); new Pool()',
  }
  test.each<[string, string]>([
    ["Dockerfile", 'CMD ["node", "dist/worker.js"]'],
    ["worker.Dockerfile", "CMD node src/worker.js"],
    ["render.yaml", "startCommand: node src/worker.js"],
    [".github/workflows/nightly.yml", "- run: node src/worker.js"],
    ["start.sh", "node src/worker.js"],
    ["ecosystem.json", '{ "apps": [{ "script": "src/worker.js" }] }'],
    ["vercel.json", '{ "functions": { "src/*.js": { "memory": 1 } } }'],
  ])("%s", (path, text) => {
    const db = (more: Files) =>
      js({ ...files, ...more }, ["pg"]).map.nodes.find(
        (n) => n.kind === "database"
      )
    expect(db({})?.unused).toBe(true)
    expect(db({ [path]: text })?.unused).toBeUndefined()
  })
})

test("tsconfig: an exact name goes first, and a base can be a package", () => {
  const m = js({
    "packages/cfg/package.json": '{ "name": "@w/cfg" }',
    "packages/cfg/base.json": "{}",
    "tsconfig.json":
      '{ "compilerOptions": { "paths": { "@/*": ["wrong/*"], "@/db": ["right/db"] } } }',
    "wrong/db.ts": "export const S = { no: String }",
    "right/db.ts": "export const S = { yes: String }",
    "src/main.js":
      'import { model, Schema } from "mongoose"; import { S } from "@/db"; model("A", new Schema(S))',
  })
  expect(m.tables).toEqual({ A: "yes" })
})

describe("what projects in other languages showed", () => {
  test("Entity Framework: columns that only the configuration names", () => {
    const m = look({
      "Shop.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"><PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" /></Project>`,
      "Data.cs": `using Microsoft.EntityFrameworkCore;
namespace Shop;
public class UserId { }
public class Place { public string City { get; } }
public class Line { public int OrderId { get; set; } }
public class Ctx : DbContext { public DbSet<Order> Orders { get; set; } public DbSet<Old> Olds { get; set; } }
public class Order { public int Id { get; set; } private string _note; }
public class Old { public int Id { get; set; } }
class A : IEntityTypeConfiguration<Order> { public void Configure(EntityTypeBuilder<Order> builder) {
  builder.ToTable("Orders", "sales");
  builder.Property<string>("_note").HasColumnName("Note");
  builder.Property<UserId>("_user").HasColumnName("UserId");
  builder.OwnsOne<Place>("_place", b => { b.Property(p => p.City).HasColumnName("City"); });
  builder.OwnsMany<Line>("_lines", y => { y.ToTable("Lines", "sales"); y.Property<int>("Count"); });
} }
class B : IEntityTypeConfiguration<Old> { public void Configure(EntityTypeBuilder<Old> builder) { builder.ToTable("Orders", "archive"); } }`,
    })
    expect(m.tables).toEqual({
      "sales.Orders": "Id Note UserId City",
      "archive.Orders": "Id",
      Lines: "OrderId Count",
    })
  })

  test("SQL: a template in a name, a name filled in later, two schemas", () => {
    const m = look({
      "go.mod": "module shop\n\nrequire github.com/lib/pq v1.0.0",
      "main.go":
        'package main\nimport ("database/sql"; _ "shop/jobs")\nfunc main() { db, _ := sql.Open("postgres", x); db.Exec(`CREATE TABLE IF NOT EXISTS %s (id int)`) }',
      "jobs/jobs.go": "package jobs\nfunc init() {}",
      "db/1.sql":
        "CREATE TABLE {{.prefix}}blocks (id int); CREATE TABLE a.users (x int); CREATE TABLE b.users (y int); ALTER TABLE b.users ADD z int;",
    })
    expect(m.tables).toEqual({ blocks: "id", users: "x", "b.users": "y z" })
    expect(m.gaps).toContain("a table whose name is worked out")
  })

  test("Laravel: its own way to split names, and a name from settings", () => {
    const m = look({
      "composer.json": `{ "require": { "laravel/framework": "*", "ext-pgsql": "*" } }`,
      "app/Models/OAuthKey.php": `<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\Model;\nclass OAuthKey extends Model {}`,
      "database/migrations/1.php": `<?php\nuse Illuminate\\Support\\Facades\\Schema;\nclass A { function up() { Schema::create('o_auth_keys', function ($t) { $t->id(); }); Schema::create($names['roles'], function ($t) { $t->id(); }); } }`,
    })
    expect(m.tables).toEqual({ o_auth_keys: "id" })
    expect(m.gaps).toBe(
      "Could not read a table whose name is worked out, so something may be missing."
    )
  })
})
