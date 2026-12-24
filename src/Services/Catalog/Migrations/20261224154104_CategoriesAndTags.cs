using System.Collections.Generic;
using Microsoft.EntityFrameworkCore.Migrations;
using NpgsqlTypes;

#nullable disable

namespace NewStore.Catalog.Migrations
{
    /// <inheritdoc />
    public partial class CategoriesAndTags : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Both columns have a default, so every existing row gets one, and code from before this migration (after a rollback)
            // still writes valid rows: it names neither column.
            migrationBuilder.AddColumn<string>(
                name: "category",
                table: "videos",
                type: "text",
                nullable: false,
                defaultValue: "Other");

            migrationBuilder.AddColumn<List<string>>(
                name: "tags",
                table: "videos",
                type: "text[]",
                nullable: false,
                defaultValueSql: "'{}'");

            // The sample catalog's categories, as sample-catalog.json now gives them, so a stack seeded before this migration
            // needs no reset (as VideoDrafts did). The sample ids are fixed and differ only in their last byte; no generated id
            // starts with zeros. Night Garden's videos stay Other.
            migrationBuilder.Sql(
                """
                UPDATE videos SET category = 'Food' WHERE id BETWEEN '00000000-0000-7000-8001-000000000011' AND '00000000-0000-7000-8001-000000000018';
                UPDATE videos SET category = 'Travel' WHERE id BETWEEN '00000000-0000-7000-8001-000000000021' AND '00000000-0000-7000-8001-000000000028';
                UPDATE videos SET category = 'Gaming' WHERE id BETWEEN '00000000-0000-7000-8001-000000000031' AND '00000000-0000-7000-8001-000000000038';
                UPDATE videos SET category = 'Education' WHERE id BETWEEN '00000000-0000-7000-8001-000000000041' AND '00000000-0000-7000-8001-000000000058';
                """);

            // A generated column may use only immutable functions, and array_to_string is stable (it takes any array, and some
            // element types print differently under other settings). For text[] its result depends on its arguments alone, so this
            // wrapper is immutable. Not STRICT: a null array gives '' instead of making the whole vector null.
            migrationBuilder.Sql(
                """
                CREATE FUNCTION tags_search_text(tags text[]) RETURNS text
                    LANGUAGE sql IMMUTABLE PARALLEL SAFE
                    RETURN coalesce(pg_catalog.array_to_string(tags, ' '), '');
                """);

            // EF drops the column and adds it again with the new expression (and its GIN index); PostgreSQL computes it for every row.
            migrationBuilder.AlterColumn<NpgsqlTsVector>(
                name: "search_vector",
                table: "videos",
                type: "tsvector",
                nullable: false,
                computedColumnSql: "to_tsvector('simple', title || ' ' || description || ' ' || tags_search_text(tags))",
                stored: true,
                oldClrType: typeof(NpgsqlTsVector),
                oldType: "tsvector")
                .OldAnnotation("Npgsql:TsVectorConfig", "simple")
                .OldAnnotation("Npgsql:TsVectorProperties", new[] { "title", "description" });

            migrationBuilder.AddCheckConstraint(
                name: "ck_videos_category",
                table: "videos",
                sql: "category IN ('Music', 'Film and animation', 'Gaming', 'Education', 'Technology', 'Sports', 'Travel', 'Food', 'Comedy', 'Other')");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "ck_videos_category",
                table: "videos");

            // The search column first: it reads tags, so tags and the function can go only after it.
            migrationBuilder.AlterColumn<NpgsqlTsVector>(
                name: "search_vector",
                table: "videos",
                type: "tsvector",
                nullable: false,
                oldClrType: typeof(NpgsqlTsVector),
                oldType: "tsvector",
                oldComputedColumnSql: "to_tsvector('simple', title || ' ' || description || ' ' || tags_search_text(tags))")
                .Annotation("Npgsql:TsVectorConfig", "simple")
                .Annotation("Npgsql:TsVectorProperties", new[] { "title", "description" });

            migrationBuilder.DropColumn(
                name: "category",
                table: "videos");

            migrationBuilder.DropColumn(
                name: "tags",
                table: "videos");

            migrationBuilder.Sql("DROP FUNCTION tags_search_text(text[]);");
        }
    }
}
