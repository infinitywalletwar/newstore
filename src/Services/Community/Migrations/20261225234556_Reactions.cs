using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace NewStore.Community.Migrations
{
    /// <inheritdoc />
    public partial class Reactions : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "reactions",
                columns: table => new
                {
                    user_id = table.Column<Guid>(type: "uuid", nullable: false),
                    video_id = table.Column<Guid>(type: "uuid", nullable: false),
                    value = table.Column<short>(type: "smallint", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_reactions", x => new { x.user_id, x.video_id });
                    table.CheckConstraint("ck_reactions_value", "value IN (1, -1)");
                });

            migrationBuilder.CreateTable(
                name: "video_daily_stats",
                columns: table => new
                {
                    video_id = table.Column<Guid>(type: "uuid", nullable: false),
                    day = table.Column<DateOnly>(type: "date", nullable: false),
                    views = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L),
                    likes = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L),
                    dislikes = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L),
                    comments = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L),
                    copies_sold = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_video_daily_stats", x => new { x.video_id, x.day });
                });

            migrationBuilder.CreateTable(
                name: "video_stats",
                columns: table => new
                {
                    video_id = table.Column<Guid>(type: "uuid", nullable: false),
                    views = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L),
                    likes = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L),
                    dislikes = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L),
                    comments = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L),
                    rating_count = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L),
                    rating_sum = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L),
                    changed_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    published_version = table.Column<long>(type: "bigint", nullable: false, defaultValue: 0L)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_video_stats", x => x.video_id);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "reactions");

            migrationBuilder.DropTable(
                name: "video_daily_stats");

            migrationBuilder.DropTable(
                name: "video_stats");
        }
    }
}
