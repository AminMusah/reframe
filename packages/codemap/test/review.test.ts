import { beforeAll, describe, expect, test } from "vitest"
import { snakeDoctrine, snakeJava } from "../src/words"

import { scan } from "../src/scan"
import { loadLanguages } from "../src/syntax"

/** What reviews found by trying to break the scanner, each once. */

beforeAll(() =>
  loadLanguages(["a.py", "a.cs", "a.go", "a.php", "a.rb", "a.java"])
)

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

const sql = (...files: string[]) =>
  look({
    "go.mod": "module shop\n\nrequire github.com/lib/pq v1.0.0",
    "main.go":
      'package main\nimport ("database/sql"; _ "github.com/lib/pq")\nfunc main() { sql.Open("postgres", x) }',
    ...Object.fromEntries(files.map((f, i) => [`db/${i + 1}.sql`, f])),
  })

describe("SQL files", () => {
  test.each<[string, string, Record<string, string>]>([
    [
      "what undoes a migration does not count",
      "-- +goose Up\nCREATE TABLE a (id int);\n-- +goose Down\nDROP TABLE a;",
      { a: "id" },
    ],
    [
      "columns named like keywords",
      "CREATE TABLE a (key text, index int, PRIMARY KEY (key), KEY by_index (index));",
      { a: "key index" },
    ],
    [
      "SQL Server, where GO ends a statement",
      "CREATE TABLE [dbo].[a] ([Id] int)\nGO\nCREATE TABLE [dbo].[b] ([Id] int)\nGO",
      { a: "Id", b: "Id" },
    ],
    [
      "a quote in a text, and rows that are copied in",
      "CREATE TABLE a (t text DEFAULT 'it\\'s');\nCOPY a (t) FROM stdin;\nit's; CREATE TABLE no (x int);\n\\.\nCREATE TABLE b (id int);",
      { a: "t", b: "id" },
    ],
    [
      "SQL Server's places to work, and its own way to rename",
      "IF OBJECT_ID('tempdb..#Cols') IS NOT NULL DROP TABLE #Cols\nCREATE TABLE #Cols ([CollectionId] int)\nINSERT INTO #Cols SELECT 1\nCREATE TABLE [dbo].[Old] ([IdInt] int)\nGO\nEXEC sys.sp_rename N'dbo.Old.IdInt', N'Id', N'COLUMN';\nEXEC sp_rename 'Old', 'New'",
      { New: "Id" },
    ],
    [
      "one table in the scripts for two databases",
      "CREATE TABLE [OrderLines] ([Id] int);\nCREATE TABLE order_lines (id int);",
      { OrderLines: "Id" },
    ],
    [
      "one spelled in two ways",
      "CREATE TABLE [Users] (id int); ALTER TABLE users ADD COLUMN name text;",
      { Users: "id name" },
    ],
    [
      "a copy of a table, and a new name",
      "CREATE TABLE a (id int, x int); CREATE TABLE b (LIKE a INCLUDING ALL); ALTER TABLE a RENAME TO c;",
      { b: "id x", c: "id x" },
    ],
  ])("%s", (_, source, tables) => expect(sql(source).tables).toEqual(tables))
})

const ef = (
  source: string,
  context = "public DbSet<Order> Orders { get; set; }"
) =>
  look({
    "Shop.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"><PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" /></Project>`,
    "Data.cs": `using Microsoft.EntityFrameworkCore;
namespace Shop;
public class Ctx : DbContext { ${context} }
${source}`,
  })
const configure = (body: string) =>
  `public DbSet<Order> Orders { get; set; } protected override void OnModelCreating(ModelBuilder model) { ${body} }`

describe("Entity Framework", () => {
  test("a field that is ignored does not hide the table", () => {
    const m = ef(
      "public class Order { public int Id { get; set; } public int Sum { get; set; } }\npublic class Event { public int Id { get; set; } }",
      configure(
        "model.Entity<Order>(o => { o.Ignore(x => x.Sum); }); model.Ignore<Event>();"
      )
    )
    expect(m.tables).toEqual({ Orders: "Id" })
  })

  test("a field named like its class does not hide the class", () => {
    const m = ef(
      "public class Order { public int Id { get; set; } public List<Slot> Slots { get; set; } }\npublic class Slot { public int Id { get; set; } }",
      "public DbSet<Order> Order { get; set; } protected override void OnModelCreating(ModelBuilder model) { model.Entity<Order>().Property(x => x.Slots).HasConversion(a, b); }"
    )
    expect(m.tables).toEqual({ Order: "Id Slots" })
  })

  test("a list without a setter leads to a table", () => {
    const m = ef(
      "public class Order { public int Id { get; set; } private List<Line> _lines; public IReadOnlyCollection<Line> Lines => _lines; }\npublic class Line { public int Id { get; set; } public int Count { get; set; } }"
    )
    expect(m.tables).toEqual({ Orders: "Id", Line: "Id Count" })
  })

  test("two lists of each other are joined by a table", () => {
    const classes =
      "public class Order { public int Id { get; set; } public List<Tag> Tags { get; set; } }\npublic class Tag { public int Id { get; set; } public List<Order> Orders { get; set; } }"
    const plain = ef(classes)
    expect(Object.keys(plain.tables).sort()).toEqual([
      "OrderTag",
      "Orders",
      "Tag",
    ])
    expect(plain.refs).toEqual(["OrderTag → Orders", "OrderTag → Tag"])
    const named = ef(
      classes,
      configure(
        'model.Entity<Order>().HasMany(x => x.Tags).WithMany(x => x.Orders).UsingEntity(j => j.ToTable("order_tags"));'
      )
    )
    expect(Object.keys(named.tables).sort()).toEqual([
      "Orders",
      "Tag",
      "order_tags",
    ])
  })

  test("a class built on an entity is kept in its table", () => {
    const m = ef(
      "public class Order { public int Id { get; set; } }\npublic class Gift : Order { public string Note { get; set; } }",
      "public DbSet<Order> Orders { get; set; } public DbSet<Gift> Gifts { get; set; }"
    )
    expect(m.tables).toEqual({ Orders: "Id Note" })
  })

  test("a part with a table of its own, and no type written", () => {
    const m = ef(
      "public class Play { public int Id { get; set; } public Anchor Anchor { get; set; } }\npublic class Anchor { public string At { get; set; } }",
      'public DbSet<Play> Plays { get; set; } protected override void OnModelCreating(ModelBuilder model) { model.Entity<Play>().OwnsOne(p => p.Anchor).ToTable("PlayAnchor"); }'
    )
    expect(m.tables).toEqual({ Plays: "Id", PlayAnchor: "At" })
  })

  test("a join with a class of its own is not made up as well", () => {
    const m = ef(
      "public class Post { public int Id { get; set; } public List<Tag> Tags { get; set; } }\npublic class Tag { public int Id { get; set; } public List<Post> Posts { get; set; } }\npublic class Tagging { public int PostId { get; set; } public int TagId { get; set; } }",
      "public DbSet<Post> Posts { get; set; } public DbSet<Tag> Tags { get; set; } protected override void OnModelCreating(ModelBuilder model) { model.Entity<Post>().HasMany(x => x.Tags).WithMany(x => x.Posts).UsingEntity<Tagging>(j => j.HasOne<Tag>().WithMany(), j => j.HasOne<Post>().WithMany()); }"
    )
    expect(Object.keys(m.tables).sort()).toEqual(["Posts", "Tagging", "Tags"])
  })

  test("a class that is called Collection is not a list", () => {
    const m = ef(
      "public class Order { public int Id { get; set; } public List<Line> Lines { get; set; } public Collection Collection { get; set; } }\npublic class Line { public int Id { get; set; } public Order Order { get; set; } }\npublic class Collection { public int Id { get; set; } public List<Order> Orders { get; set; } }"
    )
    expect(Object.keys(m.tables).sort()).toEqual([
      "Collection",
      "Line",
      "Orders",
    ])
  })

  test("a namespace that the project file opens everywhere", () => {
    const m = look({
      "Shop.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"><PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" /><Using Include="Microsoft.EntityFrameworkCore" /></Project>`,
      "Data.cs":
        "namespace Shop;\npublic class Ctx : DbContext { public DbSet<Order> Orders { get; set; } }\npublic class Order { public int Id { get; set; } }",
    })
    expect(m.tables).toEqual({ Orders: "Id" })
  })

  test("a join that is only a name, and a field that is not stored", () => {
    const m = ef(
      "public class Page { public int Id { get; set; } public List<Game> Games { get; set; } }\npublic class Game { public int Id { get; set; } public List<Page> Pages { get; set; } [NotMapped] public Event Last { get; set; } }\npublic class Event { public int Id { get; set; } }",
      'public DbSet<Page> Pages { get; set; } public DbSet<Game> Games { get; set; } protected override void OnModelCreating(ModelBuilder model) { model.Entity<Page>().HasMany(x => x.Games).WithMany(x => x.Pages).UsingEntity<Dictionary<string, object>>("PageGame", j => j.HasOne<Game>().WithMany(), j => j.HasOne<Page>().WithMany()); }'
    )
    expect(Object.keys(m.tables).sort()).toEqual(["Games", "PageGame", "Pages"])
  })

  test("two lists of each other, beside a single one", () => {
    const m = ef(
      "public class Thread { public int Id { get; set; } public User By { get; set; } public List<User> People { get; set; } }\npublic class User { public int Id { get; set; } public List<Thread> Threads { get; set; } }",
      "public DbSet<Thread> Threads { get; set; } public DbSet<User> Users { get; set; } protected override void OnModelCreating(ModelBuilder model) { model.Entity<Thread>().HasMany(x => x.People).WithMany(x => x.Threads); }"
    )
    expect(Object.keys(m.tables).sort()).toEqual([
      "ThreadUser",
      "Threads",
      "Users",
    ])
  })

  test("a second context without sets does not draw them again", () => {
    const m = ef(
      "public abstract class Plugin<T> : DbContext { }\npublic class Store { public int Id { get; set; } }\npublic class Order { public int Id { get; set; } }\npublic class Extra { public int Id { get; set; } public Store Store { get; set; } }",
      "public DbSet<Store> Stores { get; set; } protected override void OnModelCreating(ModelBuilder model) { model.Entity<Extra>(); }"
    )
    expect(m.tables).toEqual({ Stores: "Id", Extra: "Id" })
    expect(m.refs).toEqual(["Extra → Stores"])
  })

  test("a context built on the project's own identity context", () => {
    const m = look({
      "Shop.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"><PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" /></Project>`,
      "Data.cs":
        'using Microsoft.AspNetCore.Identity;\nusing Microsoft.AspNetCore.Identity.EntityFrameworkCore;\nusing Microsoft.EntityFrameworkCore;\nnamespace Shop.Data;\npublic class Ctx : IdentityUserContext<User, int> { protected override void OnModelCreating(ModelBuilder model) { model.Entity<User>().ToTable("Users"); } }\npublic class User : IdentityUser<int> { }',
      "Pg.cs": "namespace Shop.Pg;\npublic class PgCtx : Shop.Data.Ctx { }",
    })
    expect(Object.keys(m.tables).sort()).toEqual([
      "AspNetUserClaims",
      "AspNetUserLogins",
      "AspNetUserTokens",
      "Users",
    ])
  })

  const added = (body: string) =>
    ef(
      "public abstract class Base { public int Id { get; set; } }\npublic class Order { public int Id { get; set; } }\npublic class Cart : Base { }\npublic abstract class Half : Base { }",
      configure(body)
    )
  test("every class built on another one is added while running", () => {
    const m = added(
      "foreach (var type in all.Where(x => x.GetTypeInfo().IsSubclassOf(typeof(Base)))) { model.Entity(type); }"
    )
    expect(m.tables).toEqual({ Orders: "Id", Cart: "Id" })
    expect(m.gaps).toBe("")
  })
  test("classes that cannot be told are not left out in silence", () => {
    const m = added("foreach (var type in Find()) { model.Entity(type); }")
    expect(m.tables).toEqual({ Orders: "Id" })
    expect(m.gaps).toContain("classes that are added while running")
  })
  test("going through what is there already says nothing", () => {
    const m = added(
      "foreach (var type in model.Model.GetEntityTypes()) { model.Entity(type.ClrType); }"
    )
    expect(m.gaps).toBe("")
  })

  test("a context on a base that is not known here", () => {
    const m = look({
      "Shop.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"><PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" /><PackageReference Include="Volo.Abp.EntityFrameworkCore" /></Project>`,
      "Data.cs":
        "using Microsoft.EntityFrameworkCore;\nusing Volo.Abp.EntityFrameworkCore;\nnamespace Shop;\npublic class Ctx : AbpDbContext<Ctx> { public DbSet<Order> Orders { get; set; } }\npublic class Order { public int Id { get; set; } }",
    })
    expect(m.tables).toEqual({ Orders: "Id" })
    expect(m.gaps).toContain("what Ctx is built on")
  })

  test("ASP.NET's own tables, some of them the project's classes", () => {
    const m = look({
      "Shop.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"><PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" /><PackageReference Include="Microsoft.AspNetCore.Identity.EntityFrameworkCore" /></Project>`,
      "Data.cs":
        'using Microsoft.AspNetCore.Identity;\nusing Microsoft.AspNetCore.Identity.EntityFrameworkCore;\nusing Microsoft.EntityFrameworkCore;\nnamespace Shop;\npublic class Ctx : IdentityDbContext<User> { protected override void OnModelCreating(ModelBuilder model) { model.Entity<User>().ToTable("people"); model.Entity<IdentityRole>().ToTable("roles"); } }\npublic class User : IdentityUser { public string City { get; set; } }',
    })
    expect(Object.keys(m.tables).sort()).toEqual([
      "AspNetRoleClaims",
      "AspNetUserClaims",
      "AspNetUserLogins",
      "AspNetUserRoles",
      "AspNetUserTokens",
      "people",
      "roles",
    ])
    expect(m.tables.people).toMatch(/^Id UserName .* City$/)
  })

  test("newer C# than the parser knows", () => {
    const m = ef(
      "public class Order { public int Id { get; set; } public List<int> Parts { get; set; } = [];\n void F(params ReadOnlySpan<int> all) { int[] a = [1, ..all]; this?.Parts = [1, 2]; }\n public string Note { get; set; } }"
    )
    expect(m.tables).toEqual({ Orders: "Id Parts Note" })
    expect(m.gaps).toBe("")
  })
})

const laravel = (up: string, more: Files = {}) =>
  look({
    "composer.json": `{ "require": { "laravel/framework": "*", "ext-pgsql": "*" } }`,
    "database/migrations/2020_1.php": `<?php\nuse Illuminate\\Support\\Facades\\Schema;\nclass A { function up() { ${up} } }`,
    ...more,
  })

describe("Laravel", () => {
  test("names from a settings file", () => {
    const m = laravel(
      "$names = config('shop.tables'); Schema::create($names['orders'], function ($t) { $t->id(); });",
      {
        "config/shop.php":
          "<?php\nreturn ['on' => env('ON'), 'tables' => ['orders' => 'shop_orders']];",
      }
    )
    expect(m.tables).toEqual({ shop_orders: "id" })
  })

  test("what older migrations led to, written down as a dump", () => {
    const m = laravel("Schema::create('a', function ($t) { $t->id(); });", {
      "database/schema/mysql-schema.dump": "CREATE TABLE `old` (`id` int);",
      "backup/customers.dump": "CREATE TABLE secrets (id int);",
    })
    expect(m.tables).toEqual({ a: "id", old: "id" })
  })

  test.each<[string, string, string]>([
    [
      "another connection",
      "Schema::connection('logs')->create('a', function ($t) { $t->id(); });",
      "id",
    ],
    [
      "columns from a list",
      "Schema::create('a', function ($t) { foreach (['x', 'y'] as $c) { $t->string($c); } });",
      "x y",
    ],
    [
      "columns after another one",
      "Schema::create('a', function ($t) { $t->id(); }); Schema::table('a', function ($t) { $t->after('id', function ($t) { $t->string('x'); }); });",
      "id x",
    ],
    [
      "columns that are dropped by what they were made with",
      "Schema::create('a', function ($t) { $t->id(); $t->foreignId('b_id'); $t->morphs('c'); }); Schema::table('a', function ($t) { $t->dropConstrainedForeignId('b_id'); $t->dropMorphs('c'); });",
      "id",
    ],
  ])("%s", (_, up, fields) => expect(laravel(up).tables).toEqual({ a: fields }))

  test("a column whose name is worked out is not left out in silence", () => {
    const m = laravel(
      "Schema::create('a', function ($t) { $t->id(); $t->string($names['x']); });"
    )
    expect(m.tables).toEqual({ a: "id" })
    expect(m.gaps).toMatch(/\ba may have more fields than shown/)
  })

  test("what a tool writes for editors does not stand in for Laravel", () => {
    const m = look({
      "composer.json": `{ "require": { "laravel/framework": "*", "ext-pgsql": "*" } }`,
      "_ide_helper.php":
        "<?php\nnamespace { class Schema { static function create($a, $b) {} } }",
      "database/migrations/2020_1.php":
        "<?php\nclass A { function up() { Schema::create('a', function ($t) { $t->id(); }); } }",
    })
    expect(m.tables).toEqual({ a: "id" })
  })

  test("its short names need no import outside a namespace", () => {
    const m = look({
      "composer.json": `{ "require": { "laravel/framework": "*", "ext-pgsql": "*" } }`,
      "database/migrations/2020_1.php":
        "<?php\nclass A { function up() { Schema::create('a', function ($t) { $t->id(); }); } }",
      "app/Models/Mount.php":
        "<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\Model;\nuse Illuminate\\Database\\Eloquent\\Attributes\\Table;\n#[Table(name: 'a')]\nclass Mount extends Model {}",
    })
    expect(m.tables).toEqual({ a: "id" })
    expect(m.gaps).toBe("")
  })

  test("the order is by name, whichever folder", () => {
    const m = laravel("Schema::create('a', function ($t) { $t->id(); });", {
      "app/modules/migrations/2021_1.php":
        "<?php\nuse Illuminate\\Support\\Facades\\Schema;\nclass B { function up() { Schema::table('a', function ($t) { $t->string('x'); }); } }",
    })
    expect(m.tables).toEqual({ a: "id x" })
  })
})

test("Doctrine: annotations in comments", () => {
  const m = look({
    "composer.json": `{ "require": { "doctrine/orm": "*", "ext-pgsql": "*" } }`,
    "src/Entity/Order.php": `<?php
namespace App\\Entity;
use Doctrine\\ORM\\Mapping as ORM;
/**
 * An order. Mail info@example.com
 * @ORM\\Entity(repositoryClass="App\\Orders")
 * @ORM\\Table(name="orders", indexes={@ORM\\Index(columns={"note"})})
 */
class Order {
  /** @ORM\\Id @ORM\\Column(type="integer") */
  private $id;
  /** @ORM\\Column(name="remark", type="string") */
  private $note;
  /** @ORM\\ManyToOne(targetEntity="App\\Entity\\Buyer") */
  private $buyer;
  private $notStored;
}`,
    "src/Entity/Buyer.php":
      '<?php\nnamespace App\\Entity;\nuse Doctrine\\ORM\\Mapping as ORM;\n/** @ORM\\Entity @ORM\\Table("buyers") */\nclass Buyer { /** @ORM\\Id @ORM\\Column */ private $id; }',
  })
  expect(Object.keys(m.tables).sort()).toEqual(["buyers", "orders"])
  expect(m.tables.orders).toMatch(/^id note buyer/)
  expect(m.refs).toEqual(["orders → buyers"])
})

test("JPA: tables for lists, for two sides, and a second one", () => {
  const m = look({
    "pom.xml":
      "<project><dependency><artifactId>spring-boot-starter-data-jpa</artifactId></dependency><dependency><artifactId>postgresql</artifactId></dependency></project>",
    "src/Order.java": `package shop;
import jakarta.persistence.*;
@Entity @Table(name = "\`orders\`") @SecondaryTable(name = "order_notes")
class Order {
  @Id Long id;
  @Column(table = "order_notes") String note;
  @ElementCollection @CollectionTable(name = "order_codes") Set<String> codes;
  @ManyToMany Set<Tag> tags;
}`,
    "src/Tag.java":
      'package shop;\nimport jakarta.persistence.*;\n@Entity class Tag { @Id Long id; @ManyToMany(mappedBy = "tags") Set<Order> orders; }',
  })
  expect(Object.keys(m.tables).sort()).toEqual([
    "order_codes",
    "order_notes",
    "order_tag",
    "orders",
    "tag",
  ])
  expect(m.tables.orders).toBe("id")
  expect(m.tables.order_notes).toBe("id note")
})

test("Spring: a class that only its repository says is stored", () => {
  const m = look({
    "pom.xml":
      "<project><dependency><artifactId>spring-boot-starter-data-mongodb</artifactId></dependency></project>",
    "src/Note.java": "package shop;\nclass Note { String id; String text; }",
    "src/Notes.java":
      "package shop;\nimport org.springframework.data.mongodb.repository.MongoRepository;\ninterface Notes extends MongoRepository<Note, String> {}",
  })
  expect(m.tables).toEqual({ note: "id text" })
})

const gorm = (source: string) =>
  look({
    "go.mod":
      "module shop\n\nrequire (\n gorm.io/gorm v1.0.0\n gorm.io/driver/postgres v1.0.0\n)",
    "main.go": `package main\nimport ("gorm.io/gorm"; "gorm.io/gorm/schema"; "gorm.io/driver/postgres")\n${source}`,
  })
const opened = (config: string, use: string) =>
  `func main() { db, _ := gorm.Open(postgres.Open(x), &gorm.Config{${config}}); ${use} }`

describe("GORM", () => {
  test("a shared base and the shape of an answer are not tables", () => {
    const m = gorm(
      'type Base struct { ID uint `gorm:"primaryKey"` }\ntype Order struct { Base; Total int }\ntype Report struct { ID uint `gorm:"column:id"`; Sum int `gorm:"column:sum"` }\n' +
        opened("", "db.AutoMigrate(&Order{})")
    )
    expect(m.tables).toEqual({ orders: "id total" })
  })

  test("a table that an answer adds to is still a table", () => {
    const m = gorm(
      'type UserModel struct { ID uint `gorm:"primaryKey"`; Name string }\ntype Answer struct { UserModel; Token string }\n' +
        opened("", "")
    )
    expect(m.tables).toEqual({ user_models: "id name" })
  })

  test.each([
    ["a variable", "var DB *gorm.DB\nfunc open() { DB, _ = gorm.Open(x) }"],
    ["a function", "func get() (*gorm.DB, error) { return nil, nil }"],
  ])("a connection that is kept in %s", (_, source) => {
    const use = source.startsWith("var") ? "DB" : "db"
    const first = use === "db" ? "db, _ := get(); " : ""
    const m = gorm(
      `type Token struct { Id int; Name string }\n${source}\nfunc main() { postgres.Open(x); ${first}${use}.AutoMigrate(&Token{}) }`
    )
    expect(m.tables).toEqual({ tokens: "id name" })
  })

  test("names with something in front, and not in the plural", () => {
    const m = gorm(
      "type Order struct { ID uint; Total int }\n" +
        opened(
          'NamingStrategy: schema.NamingStrategy{TablePrefix: "t_", SingularTable: true}',
          "db.AutoMigrate(&Order{})"
        )
    )
    expect(m.tables).toEqual({ t_order: "id total" })
  })

  test("a struct inside another, and one only used in a question", () => {
    const m = gorm(
      'type Place struct { City string }\ntype Order struct { ID uint; Ship Place `gorm:"embedded;embeddedPrefix:ship_"` }\n' +
        opened("", "var all []Order; db.Find(&all)")
    )
    expect(m.tables).toEqual({ orders: "id ship_city" })
  })
})

const rails = (files: Files) =>
  look({
    Gemfile: 'gem "rails"\ngem "pg"',
    "app/models/application_record.rb":
      "class ApplicationRecord < ActiveRecord::Base\n  self.abstract_class = true\nend",
    ...files,
  })

describe("Rails", () => {
  test("adding to a library's class does not hide it", () => {
    const m = rails({
      "lib/more.rb":
        "module ActiveRecord\n  class Base\n    def x; end\n  end\nend",
      "app/models/order.rb": "class Order < ActiveRecord::Base\nend",
      "db/migrate/1_a.rb":
        "class A < ActiveRecord::Migration[7.0]\n  def change\n    create_table :orders do |t|\n      t.string :note\n    end\n  end\nend",
    })
    expect(m.tables).toEqual({ orders: "id note" })
    expect(m.gaps).toBe("")
  })

  test("what runs when a migration is undone, and a model inside one", () => {
    const m = rails({
      "db/migrate/1_a.rb":
        "class A < ActiveRecord::Migration[7.0]\n  class Old < ActiveRecord::Base\n  end\n  def change\n    create_table :orders do |t|\n      t.string :note\n    end\n    reversible do |dir|\n      dir.down { drop_table :orders }\n    end\n  end\nend",
    })
    expect(m.tables).toEqual({ orders: "id note" })
    expect(m.gaps).toBe("")
  })

  test("a name with what may be put in front of it", () => {
    const m = rails({
      "app/models/principal.rb":
        'class Principal < ActiveRecord::Base\n  self.table_name = "#{table_name_prefix}users#{table_name_suffix}"\nend',
      "db/migrate/1_a.rb":
        "class A < ActiveRecord::Migration[7.0]\n  def change\n    create_table :users do |t|\n    end\n  end\nend",
    })
    expect(m.tables).toEqual({ users: "id" })
    expect(m.gaps).toBe("")
  })
})

test("Flask: how it splits capitals", () => {
  const m = look({
    "requirements.txt": "flask-sqlalchemy\npsycopg2",
    "main.py":
      "from flask_sqlalchemy import SQLAlchemy\ndb = SQLAlchemy()\nclass HTTPRequest(db.Model):\n    id = db.Column(db.Integer, primary_key=True)",
  })
  expect(m.tables).toEqual({ http_request: "id" })
})

test("Django: a helper that is handed what a key leads to", () => {
  const m = django({
    "users/models.py": `${models}from django.contrib.auth.models import AbstractUser\nclass User(AbstractUser):\n    city = models.TextField()`,
    "shop/settings.py": 'AUTH_USER_MODEL = "users.User"',
    "shop/models.py": `${models}from django.conf import settings\ndef key(to):\n    return models.ForeignKey(to, on_delete=models.CASCADE)\nclass Order(models.Model):\n    buyer = key(settings.AUTH_USER_MODEL)`,
  })
  expect(m.refs).toEqual(["shop_order → users_user"])
})

test("Java: a package may be named like a folder that is left out", () => {
  const m = look({
    "pom.xml":
      "<project><dependency><artifactId>spring-boot-starter-data-jpa</artifactId></dependency><dependency><artifactId>postgresql</artifactId></dependency></project>",
    "src/main/java/shop/adapter/out/Order.java":
      "package shop.adapter.out;\nimport jakarta.persistence.*;\n@Entity class Order { @Id Long id; }",
  })
  expect(Object.keys(m.tables)).toEqual(["order"])
})

test("Doctrine: migrations in every kind of text, and a new name", () => {
  const migration = (up: string) =>
    `<?php\nnamespace M;\nclass V extends \\Doctrine\\Migrations\\AbstractMigration { function mySQLUp() { ${up} } function mySQLDown() { $this->addSql('DROP TABLE client'); } }`
  const m = look({
    "composer.json": `{ "require": { "doctrine/orm": "*", "ext-pgsql": "*" } }`,
    "migrations/Version2.php": migration(
      "$this->addSql('ALTER TABLE old RENAME TO fresh');"
    ),
    "migrations/Version1.php": migration(
      "$this->addSql(<<<'SQL'\nCREATE TABLE client (id INT, name TEXT)\nSQL); $this->addSql('CREATE TABLE old (id INT)');"
    ),
  })
  expect(m.tables).toEqual({ client: "id name", fresh: "id" })
})

test("SQL in code: a table that the same function drops is a trial", () => {
  const m = look({
    "requirements.txt": "psycopg2",
    "main.py":
      'import psycopg2\nc = psycopg2.connect("x")\ndef probe():\n    c.execute("CREATE TABLE trial (id int)")\n    c.execute("DROP TABLE trial")\ndef setup():\n    c.execute("DROP TABLE IF EXISTS kept")\n    c.execute("CREATE TABLE kept (id int)")\ndef reset():\n    c.execute("DROP TABLE kept")\n    c.execute("CREATE TABLE sqlite_sequence (x int)")',
  })
  expect(m.tables).toEqual({ kept: "id" })
})

test("XORM: names from tags, its key, and what is not a table", () => {
  const go = (name: string, body: string) => `package ${name}\n${body}`
  const m = look({
    "go.mod": "module shop\n\nrequire xorm.io/xorm v1.0.0",
    "main.go": go(
      "main",
      'import ("xorm.io/xorm"; _ "shop/entity")\nfunc main() { xorm.NewEngine("postgres", x) }'
    ),
    "entity/a.go": go(
      "entity",
      `type Order struct {
  ID string \`xorm:"not null pk autoincr BIGINT(20) id"\`
  Note string \`xorm:"not null default '' VARCHAR(50) 'remark'"\`
  Count int
  Skip int \`xorm:"-"\`
}
func (Order) TableName() string { return "orders" }
type UserLog struct { ID int64; Name string \`xorm:"index unique(a_b)"\`; At Times \`xorm:"extends"\` }
type Times struct { Made int \`xorm:"created"\` }
type Tag struct { ID int64 \`xorm:"pk autoincr"\`; UserID int64 }
type Found struct { Order \`xorm:"extends"\`; Sum int \`xorm:"sum"\` }
type Partly struct { Text string \`xorm:"text"\` }`
    ),
    "migrations/v1.go": go(
      "migrations",
      'type Old struct { ID int64 `xorm:"pk"` }'
    ),
  })
  expect(m.tables).toMatchObject({
    orders: "id remark count",
    tag: "id user_id",
  })
  expect(Object.keys(m.tables)).not.toContain("found")
  expect(Object.keys(m.tables)).not.toContain("old")
  expect(Object.keys(m.tables)).not.toContain("partly")
})

test("SQLAlchemy: a column function with something filled in", () => {
  const m = alchemy(
    "import functools\nBase = declarative_base()\nCol = functools.partial(Column, nullable=False)\nclass Order(Base):\n    __tablename__ = 'orders'\n    id = Column(Integer, primary_key=True)\n    note = Col(Text)"
  )
  expect(m.tables).toEqual({ orders: "id note" })
})

test("a message about a table is not SQL", () => {
  const m = js(
    'import pg from "pg"\nconst db = new pg.Pool()\ntry { db.query("CREATE TABLE kept (id int)"); db.query("create virtual table t using fts5(c)") } catch { console.error(\'Could not create table "foo"\'); console.error("Failed to create table bar"); console.error("Create table baz failed") }',
    ["pg"]
  )
  expect(m.tables).toEqual({ kept: "id" })
})

test("XORM: where tables are handed over, a struct that is not is no table", () => {
  const names = [..."ABCDEFGHIJ"].map((c) => `Shop${c}`)
  const m = look({
    "go.mod": "module shop\n\nrequire xorm.io/xorm v1.0.0",
    "main.go": `package main\nimport "xorm.io/xorm"\n${[...names, "Short"]
      .map((n) => `type ${n} struct { Id int64 \`xorm:"pk"\` }`)
      .join(
        "\n"
      )}\nfunc main() { e, _ := xorm.NewEngine("postgres", x); e.Sync(${names
      .map((n) => `new(${n})`)
      .join(", ")}) }`,
  })
  expect(Object.keys(m.tables)).toHaveLength(10)
  expect(m.gaps).toContain("the table of Short")
})

describe("Drizzle", () => {
  const tables = (code: string) =>
    js(
      `import { pgTable, text } from "drizzle-orm/pg-core"\nimport { drizzle } from "drizzle-orm/node-postgres"\nconst db = drizzle(url)\n${code}`,
      ["drizzle-orm", "pg"]
    )

  test("a table refers to its own references only", () => {
    const m = tables(
      'const sites = pgTable("sites", { id: text() }); const site = text().references(() => sites.id); const bases = pgTable("bases", { id: text(), siteId: site.notNull() }); const fields = pgTable("fields", { baseId: text().references(() => bases.id) })'
    )
    expect(m.refs).toEqual(["bases → sites", "fields → bases"])
  })

  test("many tables that refer to each other", () => {
    const one = (i: number) =>
      [1, 2, 3]
        .filter((n) => i >= n)
        .map((n) => `r${n}: text().references(() => t${i - n}.id)`)
    const m = tables(
      Array.from(
        { length: 80 },
        (_, i) =>
          `const t${i} = pgTable("t${i}", { ${["id: text()", ...one(i)].join(", ")} })`
      ).join("\n")
    )
    expect(Object.keys(m.tables)).toHaveLength(80)
    expect(m.refs).toHaveLength(79 + 78 + 77)
  })
})

test("Mongoose: a model and its collection by name are one", () => {
  const m = js(
    'import mongoose from "mongoose"\nmongoose.model("User", new mongoose.Schema({ name: String }))\nmongoose.connection.db.collection("users").find()\nmongoose.connection.db.collection("logs").find()'
  )
  expect(m.tables).toEqual({ User: "name", logs: undefined })
})

test("Django: a table for the history of another", () => {
  const m = django({
    "requirements.txt": "django\npsycopg2\ndjango-simple-history",
    "shop/models.py": `${models}from simple_history.models import HistoricalRecords\nclass Order(models.Model):\n    note = models.TextField()\n    history = HistoricalRecords()\nclass Line(models.Model):\n    order = models.ForeignKey(Order, on_delete=models.CASCADE)`,
  })
  expect(m.tables).toMatchObject({
    shop_order: expect.stringContaining("note"),
    shop_historicalorder: expect.stringContaining("note history_id"),
  })
  expect(m.refs).toContain("shop_line → shop_order")
})

test.each([
  ["URLShortener", "urlshortener", "urlshortener"],
  ["OAuth2Client", "oauth2_client", "oauth2_client"],
  ["OrderItem", "order_item", "order_item"],
  ["PlanB", "planb", "plan_b"],
])("%s as Hibernate and as Doctrine name it", (name, java, doctrine) => {
  expect([snakeJava(name), snakeDoctrine(name)]).toEqual([java, doctrine])
})

test("Drizzle: references written below the columns", () => {
  const m = js(
    'import { pgTable, text, foreignKey } from "drizzle-orm/pg-core"\nimport { drizzle } from "drizzle-orm/node-postgres"\nconst db = drizzle(url)\nconst users = pgTable("users", { id: text() }); const posts = pgTable("posts", { by: text() }, (t) => [foreignKey({ columns: [t.by], foreignColumns: [users.id] })]); const notes = pgTable("notes", { by: text() }, (t) => ({ fk: foreignKey({ columns: [t.by], foreignColumns: [users.id] }) }))',
    ["drizzle-orm", "pg"]
  )
  expect(m.refs).toEqual(["notes → users", "posts → users"])
})

test.each([
  [
    "Spring Boot",
    "import org.springframework.boot.SpringApplication;",
    "a_marks",
  ],
  ["plain JPA", "", "a_b"],
])("the join table of a list, in %s", (_, more, join) => {
  const entity = (name: string, rest: string) =>
    `package shop;\nimport jakarta.persistence.*;\n@Entity public class ${name} { @Id Long id; ${rest} }`
  const m = look({
    "pom.xml":
      "<project><dependencies><dependency><artifactId>postgresql</artifactId></dependency><dependency><artifactId>spring-boot-starter-data-jpa</artifactId></dependency></dependencies></project>",
    "src/main/java/shop/A.java": entity(
      "A",
      "@ManyToMany java.util.List<B> marks;"
    ),
    "src/main/java/shop/B.java": entity("B", ""),
    "src/main/java/shop/Main.java": `package shop;\n${more}\npublic class Main { public static void main(String[] a) {} }`,
  })
  expect(Object.keys(m.tables).sort()).toEqual(["a", join, "b"].sort())
})
