using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace NewStore.Catalog.Migrations
{
    /// <inheritdoc />
    public partial class TitleSuggestions : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // The suggestions' index (VideoQueries.SuggestAsync): the lower-cased title and the title under pg_c_utf8, published
            // videos only. It serves both the prefix match and the order, so a suggestion reads its first titles and stops
            // (SuggestPlanTests). EF's model cannot describe an index on an expression, so it lives here and not in the snapshot.
            migrationBuilder.Sql(
                """
                CREATE INDEX ix_videos_title_prefix ON videos (lower(title COLLATE pg_c_utf8), title COLLATE pg_c_utf8)
                    WHERE status = 'Published';
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("DROP INDEX ix_videos_title_prefix;");
        }
    }
}
