using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace NewStore.Community.Migrations
{
    /// <inheritdoc />
    public partial class ViewFlushesFlushedAt : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateIndex(
                name: "ix_view_flushes_flushed_at",
                table: "view_flushes",
                column: "flushed_at");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ix_view_flushes_flushed_at",
                table: "view_flushes");
        }
    }
}
