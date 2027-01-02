using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace NewStore.Community.Migrations
{
    /// <inheritdoc />
    public partial class CommentListIndexes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateIndex(
                name: "ix_comments_parent_id_created_at_id",
                table: "comments",
                columns: new[] { "parent_id", "created_at", "id" },
                filter: "parent_id IS NOT NULL AND deleted_at IS NULL");

            migrationBuilder.CreateIndex(
                name: "ix_comments_video_id_created_at_id",
                table: "comments",
                columns: new[] { "video_id", "created_at", "id" },
                filter: "parent_id IS NULL AND deleted_at IS NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ix_comments_parent_id_created_at_id",
                table: "comments");

            migrationBuilder.DropIndex(
                name: "ix_comments_video_id_created_at_id",
                table: "comments");
        }
    }
}
