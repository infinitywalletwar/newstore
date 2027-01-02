using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace NewStore.Catalog.Migrations
{
    /// <inheritdoc />
    public partial class RatingSort : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // sort=rating's order (VideoQueries.ListAsync): the average as EF writes it, then the count, then the id, all
            // descending, so a page reads its first rows in order and stops (RatingSortTests, which fails if the query's keys
            // and these drift apart). Only reviewed videos are listed, and only their rows are indexed: the index holds no row
            // whose average would divide by zero. EF's model cannot describe an index on an expression, so it lives here and
            // not in the snapshot.
            migrationBuilder.Sql(
                """
                CREATE INDEX ix_video_stats_rating ON video_stats
                    ((rating_sum::double precision / rating_count::double precision) DESC, rating_count DESC, video_id DESC)
                    WHERE rating_count > 0;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("DROP INDEX ix_video_stats_rating;");
        }
    }
}
