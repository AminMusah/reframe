import { posix } from "node:path"

import type { DATABASES } from "./catalog"
import { parseJson } from "./syntax/json"

type Engine = keyof typeof DATABASES

/**
 * What is different per language outside its syntax: where a project lists its
 * packages, which of those is a framework, and which one talks to a database.
 * JavaScript's own is older and lives in catalog.ts and resolve.ts.
 */
export type Ecosystem = {
  name: string
  code: RegExp
  /** The packages a file lists, or null when it is not such a file. */
  packages: (path: string, text: string) => string[] | null
  /** Other parts of the same project it is built from, by folder. */
  parts?: (path: string, text: string) => string[]
  /** Most telling first: [package, name, what it makes the program]. */
  frameworks: [RegExp, string, string][]
  /** Installed package → the engine it is a driver for. */
  drivers: [RegExp, Engine][]
  /** Imported module and name → the database it connects to. */
  clients: [RegExp, Engine][]
  /** Imported module → the package in catalog.ts for the same service. */
  services: [RegExp, string][]
  /** Namespaces that the settings open in every file. */
  opens?: (path: string, text: string) => string[]
  /** Libraries that define tables in a way nothing here reads yet. */
  stores: [RegExp, string][]
  /**
   * For languages where code does not name the package it uses: everything a
   * project lists is looked at instead, and these need no mention.
   */
  listed?: RegExp
}

const normal = (name: string) => name.toLowerCase().replace(/[._]+/g, "-")

/** Names in `name>=1.2`, one per line or per string. */
const requirement = (line: string) =>
  /^\s*([A-Za-z\d][\w.-]*)/.exec(line.replace(/#.*$/, ""))?.[1]

function pythonPackages(path: string, text: string): string[] | null {
  const file = path.slice(path.lastIndexOf("/") + 1)
  const all = (found: (string | undefined)[]) =>
    found.filter((x) => x !== undefined).map(normal)
  if (
    /^requirements.*\.txt$/.test(file) ||
    /(^|\/)requirements\/[^/]+\.txt$/.test(path)
  ) {
    return all(text.split("\n").map(requirement))
  }
  if (file === "pyproject.toml" || file === "Pipfile") {
    const out: (string | undefined)[] = []
    let section = ""
    let list = false
    for (const line of text.split("\n")) {
      const head = /^\s*\[+([^\]]+)\]+\s*$/.exec(line)?.[1]
      if (head) {
        section = head
        list = false
      } else if (/^\s*(dependencies|dev|[\w-]+)\s*=\s*\[/.test(line) || list) {
        const ours: boolean =
          list ||
          /^\s*dependencies/.test(line) ||
          /dependencies|groups/.test(section)
        if (ours) {
          for (const m of line.matchAll(/["']([^"']+)["']/g))
            out.push(requirement(m[1]))
        }
        list = ours && !/\]\s*,?\s*(#.*)?$/.test(line)
      } else if (
        /(^|\.)((dev-)?dependencies|packages|dev-packages)$/.test(section)
      ) {
        out.push(/^\s*["']?([\w.-]+)["']?\s*=/.exec(line)?.[1])
      }
    }
    return all(out.filter((x) => x !== "python"))
  }
  if (file === "setup.py" || file === "setup.cfg" || file === "manage.py")
    return []
  return null
}

const PYTHON: Ecosystem = {
  name: "Python",
  code: /\.py$/,
  packages: pythonPackages,
  frameworks: [
    [/^django$/, "Django", "Backend"],
    [/^fastapi$/, "FastAPI", "Backend"],
    [/^flask$/, "Flask", "Backend"],
    [
      /^(litestar|starlette|sanic|aiohttp|tornado|bottle|pyramid)$/,
      "$&",
      "Backend",
    ],
    [/^streamlit$/, "Streamlit", "Frontend"],
  ],
  drivers: [
    [/^(psycopg(2(-binary)?)?|asyncpg|pg8000)$/, "postgres"],
    [
      /^(mysqlclient|pymysql|aiomysql|asyncmy|mysql-connector-python)$/,
      "mysql",
    ],
    [/^aiosqlite$/, "sqlite"],
    [/^(pymssql|mssql-django|pyodbc)$/, "mssql"],
  ],
  clients: [
    [
      /^(psycopg2?|asyncpg|pg8000)(\.\w+)*\.(connect|create_pool|Connection|AsyncConnection|ConnectionPool|AsyncConnectionPool)$/,
      "postgres",
    ],
    [
      /^(MySQLdb|pymysql|aiomysql|mysql\.connector)\.(connect|create_pool)$/,
      "mysql",
    ],
    [/^(sqlite3|aiosqlite)\.connect$/, "sqlite"],
    [/^pymssql\.connect$/, "mssql"],
    [
      /^(pymongo|motor\.motor_asyncio)\.(Async)?(Mongo|IOMotor)Client$/,
      "mongodb",
    ],
    [
      /^redis(\.asyncio)?\.(Redis|StrictRedis|from_url|ConnectionPool)$/,
      "redis",
    ],
    [/^supabase\.(create_client|Client|acreate_client)$/, "supabase"],
  ],
  services: [
    [/^openai(\.|$)/, "openai"],
    [/^anthropic(\.|$)/, "@anthropic-ai/sdk"],
    [/^stripe(\.|$)/, "stripe"],
    [/^twilio(\.|$)/, "twilio"],
    [/^resend(\.|$)/, "resend"],
    [/^sentry_sdk(\.|$)/, "@sentry/node"],
    [/^slack_(sdk|bolt)(\.|$)/, "@slack/bolt"],
    [/^sendgrid(\.|$)/, "@sendgrid/mail"],
  ],
  stores: [
    [/^peewee$/, "Peewee"],
    [/^pony$/, "Pony"],
    [/^tortoise$/, "Tortoise"],
    [/^(mongoengine|beanie|odmantic)$/, "$&"],
  ],
}

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1)
const all = (text: string, re: RegExp) =>
  [...text.matchAll(re)].map((m) => m[1])

const JAVA: Ecosystem = {
  name: "Java",
  // A module is usually called after its folder.
  parts: (path, text) => [
    ...(JAVA.packages(path, text) ?? []),
    ...all(
      text,
      /\bproject\(\s*(?:path\s*[:=]\s*)?["']:(?:[\w-]+:)*([\w-]+)["']/g
    ),
  ],
  code: /\.java$/,
  packages: (path, text) => {
    const file = fileName(path)
    if (file === "pom.xml") {
      // What the project itself is called is not something it depends on.
      const own = text.replace(/<parent>[\s\S]*?<\/parent>/, "")
      return all(
        own,
        /<dependency>[\s\S]*?<artifactId>\s*([^<\s]+)\s*<\/artifactId>/g
      )
    }
    if (!/^build\.gradle(\.kts)?$/.test(file)) return null
    return [
      ...all(text, /["'][\w.-]+:([\w.-]+)(?::[^"']*)?["']/g),
      ...all(
        text,
        /\b(org\.springframework\.boot|io\.quarkus|io\.micronaut)\b/g
      ),
    ]
  },
  frameworks: [
    [/^(spring-boot.*|org\.springframework\.boot)$/, "Spring Boot", "Backend"],
    [/quarkus/, "Quarkus", "Backend"],
    [/micronaut/, "Micronaut", "Backend"],
    [/^(spring-webmvc|spring-web)$/, "Spring", "Backend"],
    [/^(jakarta|javax)\.servlet-api$/, "Java servlets", "Backend"],
  ],
  drivers: [
    [/^(postgresql|r2dbc-postgresql)$/, "postgres"],
    [/^(mysql-connector-(java|j)|mariadb-java-client)$/, "mysql"],
    [/^sqlite-jdbc$/, "sqlite"],
    [/^mssql-jdbc$/, "mssql"],
  ],
  clients: [
    [/^com\.mongodb\.(reactivestreams\.)?client\.MongoClients?$/, "mongodb"],
    [
      /^org\.springframework\.data\.mongodb\.(core\.MongoTemplate|repository\.MongoRepository)$/,
      "mongodb",
    ],
    [/^redis\.clients\.jedis\.Jedis\w*$/, "redis"],
    [
      /^org\.springframework\.data\.redis\.core\.(String)?RedisTemplate$/,
      "redis",
    ],
    [/^io\.lettuce\.core\.RedisClient$/, "redis"],
  ],
  services: [
    [/^com\.stripe(\.|$)|^stripe-java$/, "stripe"],
    [/^com\.openai(\.|$)|^openai-java$/, "openai"],
    [/^com\.anthropic(\.|$)|^anthropic-java$/, "@anthropic-ai/sdk"],
    [/^com\.twilio(\.|$)|^twilio$/, "twilio"],
    [/^com\.sendgrid(\.|$)|^sendgrid-java$/, "@sendgrid/mail"],
    [/^io\.sentry(\.|$)|^sentry(-.*)?$/, "@sentry/node"],
    [/^com\.slack(\.|$)|^(slack-api-.*|bolt.*)$/, "@slack/bolt"],
  ],
  stores: [
    [/^mybatis-plus/, "MyBatis-Plus"],
    [/^ebean$/, "Ebean"],
    [/^morphia/, "Morphia"],
  ],
  listed:
    /^(spring-|jakarta|javax|lombok|junit|mockito|assertj|hamcrest|testcontainers|slf4j|log(back|4j)|jackson|gson|guava|commons-|hibernate|jaxb|mapstruct|h2$|hsqldb|derby|flyway|liquibase|micrometer|thymeleaf|webjars|bootstrap|font-awesome|caffeine|cache-api|ehcache|jjwt|java-jwt|springdoc|swagger|mybatis|graphql|joda|io\.|org\.|rest-assured|validation-api|HikariCP|querydsl|modelmapper|opencsv|poi|kotlin)|test/,
}

const DOTNET: Ecosystem = {
  name: "C#",
  parts: (path, text) =>
    /\.csproj$/.test(path)
      ? all(text, /<ProjectReference[^>]*\bInclude="([^"]+)"/g).map((to) =>
          posix.join(
            posix.dirname(path),
            posix.dirname(to.replaceAll("\\", "/"))
          )
        )
      : [],
  code: /\.cs$/,
  opens: (path, text) =>
    /\.(cs|vb)proj$|\.props$/.test(path)
      ? all(text, /<Using\s+Include="([^"]+)"(?![^>]*\b(?:Alias|Static)=)/g)
      : [],
  packages: (path, text) =>
    /\.csproj$/.test(path)
      ? [
          ...all(text, /<PackageReference[^>]*\b(?:Include|Update)="([^"]+)"/g),
          ...all(
            text,
            /<(?:Project|Sdk|Import)[^>]*\b(?:Sdk|Name)="(Microsoft\.NET\.Sdk\.\w+|Aspire\.AppHost\.Sdk)[^"]*"/g
          ),
        ]
      : null,
  frameworks: [
    [/^Microsoft\.NET\.Sdk\.Web$/, "ASP.NET Core", "Backend"],
    [/^Microsoft\.NET\.Sdk\.BlazorWebAssembly$/, "Blazor", "Frontend"],
    [/^Microsoft\.NET\.Sdk\.Worker$/, ".NET worker", "Worker"],
    [/^Microsoft\.Azure\.Functions/, "Azure Functions", "Backend"],
  ],
  drivers: [
    [/Npgsql|PostgreSQL/i, "postgres"],
    [/MySql/i, "mysql"],
    [/Sqlite/i, "sqlite"],
    [
      /^(Microsoft\.EntityFrameworkCore\.SqlServer|(Microsoft|System)\.Data\.SqlClient)$/,
      "mssql",
    ],
  ],
  clients: [
    [/^Npgsql\.Npgsql(Connection|DataSource)$/, "postgres"],
    [/^(MySql\.Data\.MySqlClient|MySqlConnector)\.MySqlConnection$/, "mysql"],
    [/^Microsoft\.Data\.Sqlite\.SqliteConnection$/, "sqlite"],
    [/^(Microsoft|System)\.Data\.SqlClient\.SqlConnection$/, "mssql"],
    [/^MongoDB\.Driver\.(I?MongoClient|IMongoDatabase)$/, "mongodb"],
    [/^StackExchange\.Redis\.I?ConnectionMultiplexer$/, "redis"],
  ],
  services: [
    [/^Stripe(\.|$)/, "stripe"],
    [/^OpenAI(\.|$)/, "openai"],
    [/^Anthropic(\.|$)/, "@anthropic-ai/sdk"],
    [/^Twilio(\.|$)/, "twilio"],
    [/^SendGrid(\.|$)/, "@sendgrid/mail"],
    [/^Sentry(\.|$)/, "@sentry/node"],
  ],
  stores: [
    [/^(Fluent)?NHibernate$/, "NHibernate"],
    [/^linq2db/, "LINQ to DB"],
    [/^Marten$/, "Marten"],
    [/^Dapper\.Contrib$/, "Dapper.Contrib"],
  ],
  listed:
    /^(Microsoft|System|NETStandard|Swashbuckle|Serilog|NLog|AutoMapper|Mapster|MediatR|FluentValidation|FluentAssertions|Shouldly|Newtonsoft|Polly|NSwag|Scalar|Ardalis|Aspire|OpenTelemetry|Asp\.Versioning|Dapper|EFCore|coverlet|xunit|nunit|Moq|NSubstitute|Bogus|Hellang|Scrutor|Humanizer|Carter|StyleCop|Sonar|Roslyn|Respawn|Testcontainers|Azure\.Identity|Azure\.Extensions|BCrypt|Quartz|Hangfire)/i,
}

const GO: Ecosystem = {
  name: "Go",
  code: /\.go$/,
  packages: (path, text) =>
    fileName(path) === "go.mod"
      ? text
          .split("\n")
          .filter(
            (l) =>
              !/\/\/ indirect/.test(l) &&
              !/^\s*(module|replace|exclude)/.test(l)
          )
          .flatMap((l) =>
            all(l, /^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/\S+)\s+v/g)
          )
      : null,
  frameworks: [
    [/^github\.com\/gin-gonic\/gin$/, "Gin", "Backend"],
    [/^github\.com\/labstack\/echo/, "Echo", "Backend"],
    [/^github\.com\/gofiber\/fiber/, "Fiber", "Backend"],
    [/^github\.com\/go-chi\/chi/, "Go", "Backend"],
    [/^github\.com\/gorilla\/mux$/, "Go", "Backend"],
  ],
  drivers: [
    [
      /^github\.com\/(lib\/pq|jackc\/pgx)|^gorm\.io\/driver\/postgres$/,
      "postgres",
    ],
    [/^github\.com\/go-sql-driver\/mysql$|^gorm\.io\/driver\/mysql$/, "mysql"],
    [/sqlite/, "sqlite"],
    [/mssqldb|^gorm\.io\/driver\/sqlserver$/, "mssql"],
  ],
  clients: [
    [
      /^github\.com\/jackc\/pgx(\/v\d+)?(\/pgxpool)?\.(New\w*|Connect\w*|Pool|Conn)$/,
      "postgres",
    ],
    [
      /^go\.mongodb\.org\/mongo-driver(\/v2)?\/mongo\.(Connect|NewClient|Client|Database|Collection)$/,
      "mongodb",
    ],
    [
      /^github\.com\/(redis|go-redis)\/(go-)?redis(\/v\d+)?\.(New\w*Client|Client)$/,
      "redis",
    ],
    [/^github\.com\/gomodule\/redigo\/redis\.Dial/, "redis"],
  ],
  services: [
    [/^github\.com\/stripe\/stripe-go/, "stripe"],
    [/^github\.com\/(openai\/openai-go|sashabaranov\/go-openai)/, "openai"],
    [/^github\.com\/anthropics\/anthropic-sdk-go/, "@anthropic-ai/sdk"],
    [/^github\.com\/twilio\/twilio-go/, "twilio"],
    [/^github\.com\/sendgrid\/sendgrid-go/, "@sendgrid/mail"],
    [/^github\.com\/getsentry\/sentry-go/, "@sentry/node"],
    [/^github\.com\/slack-go\/slack/, "@slack/bolt"],
    [/^github\.com\/resend\/resend-go/, "resend"],
  ],
  stores: [
    [/^entgo\.io\/ent$/, "ent"],
    [/^github\.com\/uptrace\/bun$/, "Bun"],
    [/^github\.com\/(go-pg\/pg|astaxie\/beego|beego\/beego)/, "$&"],
  ],
  listed:
    /^(golang\.org|google\.golang\.org|gopkg\.in|go\.uber\.org|go\.opentelemetry\.io)\/|\/(testify|uuid|jwt|validator|viper|cobra|pflag|godotenv|env|zerolog|logrus|slug|cors|swag|gin-swagger|files|errors|migrate|goose|mock|gomock|sqlmock|decimal|cast|color|render|chi|httprate|jwtauth|sqlx|squirrel|sqlc|wire|cleanenv|cron)(\/v\d+)?$/,
}

const RUBY: Ecosystem = {
  name: "Ruby",
  code: /\.rb$/,
  packages: (path, text) =>
    fileName(path) === "Gemfile"
      ? all(text, /^\s*gem\s*\(?\s*["']([^"']+)["']/gm)
      : null,
  frameworks: [
    [/^rails$/, "Rails", "Backend"],
    [/^sinatra$/, "Sinatra", "Backend"],
    [/^hanami$/, "Hanami", "Backend"],
  ],
  drivers: [
    [/^pg$/, "postgres"],
    [/^(mysql2|trilogy)$/, "mysql"],
    [/^sqlite3$/, "sqlite"],
    [/^tiny_tds$/, "mssql"],
  ],
  clients: [
    [/^PG(::Connection)?\./, "postgres"],
    [/^Mysql2::Client/, "mysql"],
    [/^Redis(::Client)?$|^Redis\.new$/, "redis"],
    [/^Mongo::Client$/, "mongodb"],
  ],
  services: [
    [/^Stripe(::|$)|^stripe$/, "stripe"],
    [/^OpenAI(::|$)|^(ruby-)?openai$/, "openai"],
    [/^Anthropic(::|$)|^anthropic$/, "@anthropic-ai/sdk"],
    [/^Twilio(::|$)|^twilio-ruby$/, "twilio"],
    [/^Sentry(::|$)|^sentry-/, "@sentry/node"],
    [/^SendGrid(::|$)|^sendgrid-ruby$/, "@sendgrid/mail"],
    [/^Resend(::|$)|^resend$/, "resend"],
    [/^Slack(::|$)|^slack-ruby-client$/, "@slack/bolt"],
  ],
  stores: [
    [/^mongoid$/, "Mongoid"],
    [/^sequel$/, "Sequel"],
    [/^rom-sql$/, "ROM"],
  ],
  listed:
    /^(rails|action|active|puma|unicorn|thin|rack|bootsnap|sass|uglifier|coffee|jquery|turbolinks|turbo|stimulus|importmap|propshaft|sprockets|jsbundling|cssbundling|tailwindcss|jbuilder|devise|pundit|cancan|bcrypt|jwt|rspec|factory_bot|faker|capybara|selenium|webdrivers|byebug|debug|pry|web-console|spring|listen|rubocop|brakeman|simplecov|sdoc|tzinfo|kaminari|pagy|will_paginate|image_processing|solid_|kamal|thruster|dotenv|annotate|letter_opener|bullet|shoulda|database_cleaner|acts|friendly_id|simple_form|haml|slim|nokogiri|oj|therubyracer|capistrano|foreman|hiredis|rexml|responders|responsive|doorkeeper|omniauth)/,
}

const PHP: Ecosystem = {
  name: "PHP",
  code: /\.php$/,
  packages: (path, text) => {
    if (fileName(path) !== "composer.json") return null
    const read = parseJson(text)
    return ["require", "require-dev"].flatMap((k) =>
      Object.keys((read?.[k] as object) ?? {})
    )
  },
  frameworks: [
    [/^laravel\/framework$/, "Laravel", "Backend"],
    [/^symfony\/framework-bundle$/, "Symfony", "Backend"],
    [/^slim\/slim$/, "Slim", "Backend"],
  ],
  drivers: [
    [/^ext-(pdo_)?pgsql$/, "postgres"],
    [/^ext-(pdo_)?mysqli?$/, "mysql"],
    [/^ext-(pdo_)?sqlite3?$/, "sqlite"],
  ],
  clients: [
    [/^(\\|Predis)\.(Redis|Client)$/, "redis"],
    [/^Illuminate\\Support\\Facades\.Redis$/, "redis"],
    [/^MongoDB\.Client$/, "mongodb"],
  ],
  services: [
    [/^Stripe(\\|$)|^stripe\//, "stripe"],
    [/^OpenAI(\\|$)|^openai-php\//, "openai"],
    [/^Anthropic(\\|$)|^anthropic-ai\//, "@anthropic-ai/sdk"],
    [/^Twilio(\\|$)|^twilio\//, "twilio"],
    [/^Sentry(\\|$)|^sentry\//, "@sentry/node"],
    [/^SendGrid(\\|$)|^sendgrid\//, "@sendgrid/mail"],
  ],
  stores: [
    [/^propel\/propel/, "Propel"],
    [/^(jenssegers|mongodb)\/(laravel-)?mongodb$/, "MongoDB for Laravel"],
  ],
  listed:
    /^(php$|ext-|laravel\/|illuminate\/|symfony\/|doctrine\/|twig\/|phpunit\/|mockery\/|fakerphp\/|fzaninotto\/|nunomaduro\/|filp\/|spatie\/|barryvdh\/|monolog\/|nesbot\/|guzzlehttp\/|ramsey\/|tymon\/|psr\/|phpstan\/|squizlabs\/|friendsofphp\/|pestphp\/|inertiajs\/|tightenco\/|livewire\/|league\/|nelmio\/|lexik\/|dama\/)/,
}

export const ECOSYSTEMS: Ecosystem[] = [PYTHON, JAVA, DOTNET, GO, RUBY, PHP]

export const ecosystemOf = (path: string) =>
  ECOSYSTEMS.find((e) => e.code.test(path))

/** Files that list packages; they are read, never run. */
export const isPackageList = (path: string) =>
  ECOSYSTEMS.some((e) => e.packages(path, "") !== null)
