import { beforeAll, describe, expect, test } from "vitest"

import { LIBRARIES } from "../src/libraries"
import { scan } from "../src/scan"
import { loadLanguages } from "../src/syntax"

/**
 * One shop, in every language: users, and orders that point at a user. However
 * it is written and wherever its parts are, the map has to be the same.
 */
type Language = {
  library: string
  /** What is the same in every spelling. */
  files: Record<string, string>
  spellings: Record<string, Record<string, string>>
  tables: Record<string, string[]>
  /** It has no way to say that one table points at another. */
  noRefs?: true
}

const JPA = "import jakarta.persistence.*;"
const javaUser = `@Entity @Table(name = "users") public class User { @Id private Long id; private String email; @Transient private String shown; static final int MAX = 1; }`
const efUser = `public class User { public int Id { get; set; } public string Email { get; set; } [NotMapped] public string Shown { get; set; } public string Label => Email; public List<Order> Orders { get; set; } }`
const efOrder = `public class Order { public int Id { get; set; } public int BuyerId { get; set; } public User Buyer { get; set; } }`
const efUsing = `using Microsoft.EntityFrameworkCore;\nusing System.ComponentModel.DataAnnotations.Schema;\n`
const efSets = `public DbSet<User> Users { get; set; } public DbSet<Order> Orders => Set<Order>();`
const railsUsers = `create_table "users" do |t|\n t.string "email", null: false\n end`
const railsOrders = `create_table :orders do |t|\n t.references :buyer, foreign_key: { to_table: :users }\n end`
const goHead = `package models\nimport "gorm.io/gorm"\n`
const phpUsers = `Schema::create('users', function (Blueprint $table) { $table->id(); $table->string('email')->unique(); });`
const phpHead = `<?php\nuse Illuminate\\Database\\Migrations\\Migration; use Illuminate\\Database\\Schema\\Blueprint; use Illuminate\\Support\\Facades\\Schema;\n`
const migration = (body: string) =>
  `${phpHead}return new class extends Migration { public function up() { ${body} } public function down() { Schema::dropIfExists('users'); } };`

const LANGUAGES: Record<string, Language> = {
  Java: {
    library: "JPA",
    files: {
      "pom.xml": `<project><dependencies><dependency><artifactId>spring-boot-starter-data-jpa</artifactId></dependency><dependency><artifactId>postgresql</artifactId></dependency></dependencies></project>`,
    },
    spellings: {
      "one package": {
        "src/main/java/shop/User.java": `package shop; ${JPA} ${javaUser}`,
        "src/main/java/shop/Order.java": `package shop; ${JPA} @Entity @Table(name = "orders") class Order { @Id Long id; @ManyToOne User buyer; }`,
      },
      "two packages": {
        "src/main/java/shop/people/User.java": `package shop.people; ${JPA} ${javaUser}`,
        "src/main/java/shop/sales/Order.java": `package shop.sales; import shop.people.User; import javax.persistence.Entity; import javax.persistence.Table; import javax.persistence.Id; import javax.persistence.ManyToOne; @Entity(name = "x") @Table(name = "orders") class Order { @Id Long id; @ManyToOne User buyer; }`,
      },
      "a shared parent, a constant and annotated getters": {
        "src/main/java/shop/Base.java": `package shop; ${JPA} @MappedSuperclass abstract class Base { static final String ORDERS = "orders"; @Id protected Long id; }`,
        "src/main/java/shop/User.java": `package shop; ${JPA} @Entity @Table(name = "users") class User extends Base { private String email; }`,
        "src/main/java/shop/Order.java": `package shop; ${JPA} @Entity @Table(name = Base.ORDERS) class Order extends Base { private User buyer; @ManyToOne public User getBuyer() { return buyer; } @JsonIgnore public boolean isNew() { return true; } }`,
      },
      "names in full": {
        "src/main/java/shop/User.java": `package shop; @jakarta.persistence.Entity @jakarta.persistence.Table(name = "users") class User { @jakarta.persistence.Id Long id; String email; }`,
        "src/main/java/shop/Order.java": `package shop; ${JPA} @Entity @Table(name = "orders") class Order { @Id Long id; @ManyToOne shop.User buyer; }`,
      },
    },
    tables: { orders: ["id", "buyer"], users: ["id", "email"] },
  },
  "C#": {
    library: "Entity Framework",
    files: {
      "Shop.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"><PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" /></Project>`,
      "Program.cs": `builder.Services.AddDbContext<Shop.Data.ShopContext>(o => o.UseNpgsql(text));`,
    },
    spellings: {
      "one file": {
        "Data.cs": `${efUsing}namespace Shop.Data;\npublic class ShopContext : DbContext { ${efSets} }\n${efUser}\n${efOrder}`,
      },
      "several namespaces, and a name given in code": {
        "Data.cs": `${efUsing}using Shop.Models;\nnamespace Shop.Data { public class ShopContext(DbContextOptions o) : DbContext(o) { public DbSet<User> People { get; set; } public DbSet<Order> Orders { get; set; } protected override void OnModelCreating(ModelBuilder b) { b.Entity<User>().ToTable("Users"); } } }`,
        "Models.cs": `${efUsing}using System.Collections.Generic;\nnamespace Shop.Models { ${efUser}\n${efOrder} }`,
      },
      "a configuration class": {
        "Data.cs": `${efUsing}namespace Shop.Data;\npublic class ShopContext : DbContext { public DbSet<User> People { get; set; } public DbSet<Order> Orders { get; set; } }\n${efUser}\n${efOrder}\nclass UserMap : IEntityTypeConfiguration<User> { public void Configure(EntityTypeBuilder<User> builder) { builder.ToTable("Users"); } }`,
      },
      "global usings, parts in two files, a shared parent": {
        "Usings.cs": `global using Microsoft.EntityFrameworkCore;\nglobal using Shop.Models;`,
        "Data.cs": `namespace Shop.Data;\npublic partial class ShopContext : DbContext { ${efSets} }`,
        "Base.cs": `namespace Shop.Models;\npublic abstract class Base { public int Id { get; set; } }`,
        "User.cs": `namespace Shop.Models;\npublic partial class User : Base { }`,
        "User.More.cs": `namespace Shop.Models;\npublic partial class User { public string Email { get; set; } }`,
        "Order.cs": `namespace Shop.Models;\npublic class Order : Base { public int BuyerId { get; set; } public User? Buyer { get; set; } }`,
      },
      "only what OnModelCreating lists": {
        "Data.cs": `${efUsing}namespace Shop.Data;\npublic class ShopContext : DbContext { protected override void OnModelCreating(ModelBuilder b) { b.Entity<User>(e => { e.ToTable("Users"); }); b.Entity<Order>(e => e.ToTable("Orders")); } }\n${efUser}\n${efOrder}`,
      },
    },
    tables: { Orders: ["Id", "BuyerId"], Users: ["Id", "Email"] },
  },
  Go: {
    library: "GORM",
    files: {
      "go.mod":
        "module example.com/shop\n\nrequire (\n\tgorm.io/gorm v1.25.0\n\tgorm.io/driver/postgres v1.5.0\n)",
      "main.go": `package main\nimport ("gorm.io/gorm"; "gorm.io/driver/postgres")\nfunc main() { db, _ := gorm.Open(postgres.Open(dsn), &gorm.Config{}); _ = db }`,
    },
    spellings: {
      "one package": {
        "models/user.go": `${goHead}type User struct { ID uint; Email string \`gorm:"uniqueIndex"\`; Shown string \`gorm:"-"\` }\ntype Order struct { ID uint \`gorm:"primaryKey"\`; BuyerID uint; Buyer User }`,
      },
      "two packages": {
        "people/user.go": `package people\ntype User struct { ID uint \`gorm:"primaryKey"\`; Email string }`,
        "sales/order.go": `package sales\nimport p "example.com/shop/people"\ntype Order struct { ID uint \`gorm:"primaryKey"\`; BuyerID uint; Buyer *p.User }`,
      },
      "only named in AutoMigrate, with names of their own": {
        "models/a.go": `package models\ntype Person struct { ID uint; Email string }\nfunc (Person) TableName() string { return "users" }\ntype Sale struct { ID uint; BuyerID uint; Buyer Person }\nfunc (s *Sale) TableName() string { return "orders" }`,
        "setup.go": `package main\nimport ("gorm.io/gorm"; "example.com/shop/models")\nfunc setup(db *gorm.DB) { db.AutoMigrate(&models.Person{}, &models.Sale{}) }`,
      },
      "a shared base, and a struct for an answer": {
        "models/a.go": `${goHead}type Base struct { ID uint \`gorm:"primaryKey"\` }\ntype User struct { Base; Email string }\ntype Order struct { Base; BuyerID uint; Buyer User }\ntype OrderAnswer struct { Order; Total int }`,
      },
    },
    tables: { orders: ["id", "buyer_id"], users: ["id", "email"] },
  },
  "Go with XORM": {
    library: "XORM",
    files: {
      "go.mod":
        "module example.com/shop\n\nrequire (\n\txorm.io/xorm v1.3.0\n\tgithub.com/lib/pq v1.10.0\n)",
      "main.go": `package main\nimport ("xorm.io/xorm"; _ "github.com/lib/pq")\nfunc main() { db, _ := xorm.NewEngine("postgres", dsn); _ = db }`,
    },
    spellings: {
      "names from tags": {
        "models/a.go": `package models\ntype User struct { ID int64 \`xorm:"pk autoincr 'id'"\`; Mail string \`xorm:"VARCHAR(50) email"\`; Shown string \`xorm:"-"\` }\nfunc (User) TableName() string { return "users" }\ntype Order struct { ID int64 \`xorm:"pk"\`; BuyerID int64 \`xorm:"index"\` }\nfunc (o *Order) TableName() string { return "orders" }`,
      },
    },
    tables: { orders: ["id", "buyer_id"], users: ["id", "email"] },
    noRefs: true,
  },
  Ruby: {
    library: "Active Record",
    files: {
      Gemfile: `gem "rails"\ngem "pg"`,
      "app/models/user.rb": "class User < ApplicationRecord\nend",
      "app/models/application_record.rb":
        "class ApplicationRecord < ActiveRecord::Base\n  primary_abstract_class\nend",
      "app/models/order.rb": `class Order < ApplicationRecord\n  belongs_to :buyer, class_name: "User"\nend`,
    },
    spellings: {
      "schema.rb": {
        "db/schema.rb": `ActiveRecord::Schema[7.1].define(version: 1) do\n${railsUsers}\n${railsOrders}\nend`,
        "db/migrate/1_old.rb": `class Old < ActiveRecord::Migration[7.1]\n def change\n create_table :gone do |t|\n end\n end\nend`,
      },
      "migrations, with changes": {
        "db/migrate/1_a.rb": `class A < ActiveRecord::Migration[7.1]\n def change\n create_table :people do |t|\n t.string :mail, :junk\n end\n end\nend`,
        "db/migrate/2_b.rb": `class B < ActiveRecord::Migration[7.1]\n def up\n rename_table :people, :users\n rename_column :users, :mail, :email\n remove_column :users, :junk\n ${railsOrders}\n end\n def down\n drop_table :orders\n end\nend`,
      },
    },
    tables: { orders: ["id", "buyer_id"], users: ["id", "email"] },
  },
  PHP: {
    library: "Eloquent",
    files: {
      "composer.json": `{ "require": { "laravel/framework": "^11", "ext-pgsql": "*" } }`,
      "app/Models/User.php": `<?php\nnamespace App\\Models;\nuse Illuminate\\Foundation\\Auth\\User as Authenticatable;\nclass User extends Authenticatable { public function orders() { return $this->hasMany(Order::class); } }`,
      "app/Models/Order.php": `<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\Model;\nclass Order extends Model { public function buyer() { return $this->belongsTo(User::class)->withDefault(); } }`,
    },
    spellings: {
      "one file": {
        "database/migrations/1_a.php": migration(
          `${phpUsers} Schema::create('orders', function (Blueprint $table) { $table->id(); $table->foreignId('buyer_id')->constrained('users')->cascadeOnDelete(); });`
        ),
      },
      "changes afterwards": {
        "database/migrations/1_a.php": migration(
          `Schema::create('people', function ($t) { $t->bigIncrements('id'); $t->string('email'); $t->text('junk')->nullable(); });`
        ),
        "database/migrations/2_b.php": migration(
          `Schema::rename('people', 'users'); Schema::table('users', function (Blueprint $t) { $t->dropColumn(['junk']); }); Schema::create('orders', function (Blueprint $t) { $t->id(); $t->unsignedBigInteger('buyer_id'); $t->foreign('buyer_id')->references('id')->on('users')->onDelete('cascade'); });`
        ),
      },
    },
    tables: { orders: ["id", "buyer_id"], users: ["id", "email"] },
  },
  "PHP with Doctrine": {
    library: "Doctrine",
    files: {
      "composer.json": `{ "require": { "symfony/framework-bundle": "*", "doctrine/orm": "*", "ext-pdo_pgsql": "*" } }`,
    },
    spellings: {
      attributes: {
        "src/Entity/User.php": `<?php\nnamespace App\\Entity;\nuse Doctrine\\ORM\\Mapping as ORM;\n#[ORM\\Entity]\n#[ORM\\Table(name: 'users')]\nclass User { #[ORM\\Id, ORM\\Column] private ?int $id = null; #[ORM\\Column(length: 180)] private string $email; private string $shown; }`,
        "src/Entity/Order.php": `<?php\nnamespace App\\Entity;\nuse Doctrine\\ORM\\Mapping\\{Entity, Table, Column, Id, ManyToOne};\n#[Entity, Table('orders')]\nclass Order { #[Id, Column] private int $id; public function __construct(#[ManyToOne] private User $buyer) {} }`,
      },
    },
    tables: { orders: ["id", "buyer"], users: ["id", "email"] },
  },
}

beforeAll(() => loadLanguages(["a.java", "a.cs", "a.go", "a.rb", "a.php"]))

describe.each(Object.keys(LANGUAGES))("%s", (name) => {
  const { files, spellings, tables, library, noRefs } = LANGUAGES[name]
  const map = (spelling: string, libraries = LIBRARIES) =>
    scan(
      new Map(Object.entries({ ...files, ...spellings[spelling] })),
      "shop",
      undefined,
      undefined,
      libraries
    )

  test.each(Object.keys(spellings))("%s", (spelling) => {
    const m = map(spelling)
    const found = m.nodes.filter((n) => n.kind === "table")
    expect(
      Object.fromEntries(
        found.map((n) => [n.name, n.fields?.map((f) => f.name)])
      )
    ).toEqual(tables)
    expect(new Set(found.map((n) => n.parent))).toEqual(
      new Set(["database:postgres"])
    )
    const byId = new Map(m.nodes.map((n) => [n.id, n.name.toLowerCase()]))
    const refs = m.edges
      .filter((e) => e.kind === "ref")
      .map((e) => `${byId.get(e.from)} → ${byId.get(e.to)}`)
    expect(refs).toEqual(noRefs ? [] : ["orders → users"])
    expect(m.gaps.map((g) => g.says)).toEqual([])
    expect(m.nodes.filter((n) => n.unused || n.unclear)).toEqual([])
  })

  test("without its library, the map says what is missing", () => {
    const m = map(
      Object.keys(spellings)[0],
      LIBRARIES.filter((l) => l.name !== library)
    )
    expect(m.nodes.filter((n) => n.kind === "table")).toEqual([])
    expect(m.gaps.map((g) => g.says).join()).toContain(`Uses ${library}`)
  })
})

test.each([
  {
    library: "Spring Data MongoDB",
    database: "database:mongodb",
    files: {
      "pom.xml":
        "<project><dependency><artifactId>spring-boot-starter-data-mongodb</artifactId></dependency></project>",
      "src/main/java/shop/User.java":
        'package shop; import org.springframework.data.mongodb.core.mapping.Document; import org.springframework.data.annotation.Id; @Document(collection = "users") public class User { @Id private String id; private String email; }',
    },
  },
  {
    library: "database/sql",
    database: "database:postgres",
    files: {
      "go.mod": "module shop\n\nrequire github.com/lib/pq v1.10.0",
      "main.go":
        'package main\nimport ("database/sql"; _ "github.com/lib/pq")\nfunc main() { db, err := sql.Open("postgres", url) }',
      "migrations/1.up.sql":
        "CREATE TABLE users (id serial, email varchar(255));",
      "migrations/1.down.sql": "DROP TABLE users;",
    },
  },
])("$library", ({ files, database }) => {
  const m = scan(new Map(Object.entries(files)), "shop")
  const tables = m.nodes.filter((n) => n.kind === "table")
  expect(
    tables.map((n) => [n.parent, n.name, n.fields?.map((f) => f.name)])
  ).toEqual([[database, "users", ["id", "email"]]])
  expect(m.gaps).toEqual([])
  expect(m.edges.filter((e) => e.kind === "uses").map((e) => e.to)).toEqual([
    database,
  ])
})
