export type Source = { name: string; repo: string; commit: string }

/**
 * Public projects with known tables. The tables were written from each
 * project's own schema, models and migrations; never edit them to match what
 * the scanner says.
 *
 * Counted: every table a model, a schema or a CREATE TABLE names. Join tables
 * a framework makes for itself are in `also`: showing one is right, leaving it
 * out is not a miss.
 */
export type Truth = Source & {
  sql?: TableNames
  documents?: TableNames
  also?: TableNames
}

/** `a|b` where the code name and the stored name differ and both are right. */
type TableNames = string

export const PROJECTS: Truth[] = [
  {
    name: "mongoose-commonjs",
    repo: "hagopj13/node-express-boilerplate",
    commit: "179ae84efec61b14206d0305d941daed6c6d07f9",
    documents: "Token User",
  },
  {
    name: "prisma-next",
    repo: "shadcn-ui/taxonomy",
    commit: "298a8857c7128a0d121e7f699dfd729f23b3966d",
    sql: "accounts sessions users verification_tokens posts",
  },
  {
    name: "drizzle-next",
    repo: "vercel/ai-chatbot",
    commit: "a8989b522fa3672a2ae52f053105e40993b36ca1",
    sql: "User Chat Message_v2|message Vote_v2|vote Document Suggestion Stream",
  },
  {
    name: "typeorm-nest",
    repo: "lujakob/nestjs-realworld-example-app",
    commit: "c1c2cc4e448b279ff083272df1ac50d20c3304fa",
    sql: "article comment follows tag user",
    also: "user_favorites_article",
  },
  {
    name: "sequelize",
    repo: "sequelize/express-example",
    commit: "7304dc6ff4b842b06301d962bd0bcb07454042b8",
    sql: "instrument orchestra user",
  },
  {
    name: "django",
    repo: "gothinkster/django-realworld-example-app",
    commit: "29c9d42831fa0cfc5a4aa7561f674396eacf20a2",
    sql: "Article|articles_article Comment|articles_comment Tag|articles_tag User|authentication_user Profile|profiles_profile",
    also: "articles_article_tags profiles_profile_follows profiles_profile_favorites",
  },
  {
    name: "fastapi-sqlmodel",
    repo: "fastapi/full-stack-fastapi-template",
    commit: "72214c573fb2cdf3d234382ca0a0890c00b8234c",
    sql: "User Item",
  },
  {
    name: "go-gorm",
    repo: "gothinkster/golang-gin-realworld-example-app",
    commit: "de2be2ab883217c609a22b3872f200d9fad9cfb9",
    sql: "ArticleModel TagModel FavoriteModel ArticleUserModel CommentModel UserModel FollowModel",
    also: "article_tags",
  },
  {
    name: "rails",
    repo: "gothinkster/rails-realworld-example-app",
    commit: "a2ae4fff78b3337683cea988c023281dcb5551b9",
    sql: "articles comments favorites follows taggings tags users",
  },
  {
    name: "laravel",
    repo: "gothinkster/laravel-realworld-example-app",
    commit: "e45c37c8a5f57131c9d239f1fc104c227e66b6ee",
    sql: "users articles comments tags article_tag favorites follows",
  },
  {
    name: "spring-jpa",
    repo: "spring-projects/spring-petclinic",
    commit: "3be767b4d6ebde5e331302c546d31a3e6884737c",
    sql: "owners pets types|PetType visits specialties vets",
    also: "vet_specialties",
  },
  {
    name: "dotnet-ef",
    repo: "gothinkster/aspnetcore-realworld-example-app",
    commit: "94e18d8c8d8f98e989d72307401d3bc0ec8bf3e5",
    sql: "Articles Comments Persons Tags ArticleTags ArticleFavorites FollowedPeople",
  },
  {
    name: "rust-sqlx",
    repo: "launchbadge/realworld-axum-sqlx",
    commit: "f1b25654773228297e35c292f357d33b7121a101",
    sql: "user follow article article_favorite article_comment",
  },
  {
    name: "django-auth",
    repo: "wsvincent/djangox",
    commit: "063b54bd740750d5a46e2ede6c207eb93bd6e667",
    sql: "CustomUser|accounts_customuser",
  },
  {
    name: "dotnet-clean",
    repo: "jasontaylordev/CleanArchitecture",
    commit: "daf46a6d250f85cf27e0489229f05cd3ccdde891",
    sql: "TodoLists TodoItems",
    // What `IdentityDbContext<ApplicationUser>` makes, as .NET itself wrote it
    // down for that class in the migrations of dotnet-architecture/eShopOnWeb.
    also: "ApplicationUser|AspNetUsers AspNetRoles AspNetUserRoles AspNetUserClaims AspNetUserLogins AspNetUserTokens AspNetRoleClaims",
  },
  {
    name: "flask-sqlalchemy",
    repo: "gothinkster/flask-realworld-example-app",
    commit: "4b95fb2227dfeb5dd1a45d89b2bf48630b93fd28",
    sql: "favoritor_assoc tag_assoc Tags Comment Article followers_assoc UserProfile User",
  },
  {
    name: "prisma-express",
    repo: "gothinkster/node-express-realworld-example-app",
    commit: "30b68e1e881462b2f4164ea09ab4c4f5699c7b0b",
    sql: "Article Comment Tag User",
    also: "_UserFavorites _UserFollows _ArticleToTag",
  },
  {
    name: "spring-mybatis",
    repo: "gothinkster/spring-boot-realworld-example-app",
    commit: "ee17e31aafe733d98c4853c8b9a74d7f2f6c924a",
    sql: "users articles article_favorites follows tags article_tags comments",
  },
  {
    name: "nest-two-stores",
    repo: "brocoders/nestjs-boilerplate",
    commit: "9620f159eefe38f47747d02ab162852367c5472c",
    sql: "role status file user session",
    documents:
      "FileSchemaClass|files SessionSchemaClass|sessions UserSchemaClass|users",
  },
  {
    name: "spring-rest",
    repo: "spring-petclinic/spring-petclinic-rest",
    commit: "5ccf74835e2101802cb4ab1d4469111674ff9f56",
    sql: "owners pets types|PetType visits specialties vets users roles",
    also: "vet_specialties",
  },
]

/**
 * Larger projects whose own tools wrote their tables down in a file. The answer
 * is that file (generated.ts), so nobody here can get it wrong or soften it.
 * `differs` says why the map and the file do not agree; a missing table without
 * that reason is refused. It excuses nothing that was found before.
 */
export const EXAMINED: (Source & { differs?: string })[] = [
  {
    name: "SimplCommerce",
    repo: "simplcommerce/SimplCommerce",
    commit: "30d5b789993e1e57a02ca7d4b1077bf814c290e2",
    differs:
      "A known fault of the scanner. All 70 missing tables are on the map, under the name of their class: Activity for ActivityLog_Activity. SimplDbContext.cs puts the module in front of each name in a loop, which the scanner does not follow and does not say. The other 4 belong to the Notifications module, which modules.json leaves out.",
  },
  {
    name: "dokploy",
    repo: "Dokploy/dokploy",
    commit: "f6a79b92773473b09a22d6b1d4f6fd913f39797e",
  },
  {
    name: "openstatus",
    repo: "openstatusHQ/openstatus",
    commit: "4c9c2c466140f0a8dde711446163702c37c0f4ee",
    differs:
      "status_reports_to_pages is real: migration 0011 makes it and none drops it. Only the code stopped using it.",
  },
  {
    name: "eShop",
    repo: "dotnet/eShop",
    commit: "f75cb1d7f56b6a65dbe0eb578a3e8317a542d6bd",
  },
  {
    name: "BookCave",
    repo: "DStrik/BookCave",
    commit: "e2540285be8bf395b97b503166599ebd38a8646d",
  },
  {
    name: "PropTrac-backend",
    repo: "elizabeth-trotter/PropTrac-backend",
    commit: "3cc24c36a1b6e4b9026809ca8adcddc67e38b742",
  },
  {
    name: "discohook",
    repo: "discohook/discohook",
    commit: "4b93b2f5476222a91332ddef293acf0d4953b757",
  },
  {
    name: "humantryx",
    repo: "adarshaacharya/humantryx",
    commit: "3c7b8798fb80486b9c8dcc485864878260da789a",
  },
  {
    name: "real-estate-api-demo",
    repo: "catarizea/real-estate-api-demo",
    commit: "bd55753b7eb7f0f347c37b6c6aa3a981b72a0f35",
    differs:
      "The table `all` is real: sql/createAllTableFromView.sql makes it by hand, so Drizzle does not know it.",
  },
  {
    name: "Mafia",
    repo: "acajic/Mafia",
    commit: "f7eddf1a4ae27b6ba5f0b765194e44e205f8a869",
  },
  {
    name: "smartvpn-billing",
    repo: "Mehonoshin/smartvpn-billing",
    commit: "44ac32aaf542ef17c042ef5d44c20b5f636480b1",
  },
]
