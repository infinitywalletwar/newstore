using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace NewStore.Catalog.Migrations
{
    /// <inheritdoc />
    public partial class Snapshots : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "comments_enabled",
                table: "videos",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<long>(
                name: "snapshot_version",
                table: "videos",
                type: "bigint",
                nullable: false,
                defaultValue: 0L);

            migrationBuilder.AddColumn<long>(
                name: "version",
                table: "videos",
                type: "bigint",
                nullable: false,
                defaultValue: 1L);

            migrationBuilder.AddColumn<string>(
                name: "visibility",
                table: "videos",
                type: "text",
                nullable: false,
                defaultValue: "Public");

            migrationBuilder.AddColumn<long>(
                name: "snapshot_version",
                table: "channels",
                type: "bigint",
                nullable: false,
                defaultValue: 0L);

            migrationBuilder.AddColumn<long>(
                name: "version",
                table: "channels",
                type: "bigint",
                nullable: false,
                defaultValue: 1L);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "comments_enabled",
                table: "videos");

            migrationBuilder.DropColumn(
                name: "snapshot_version",
                table: "videos");

            migrationBuilder.DropColumn(
                name: "version",
                table: "videos");

            migrationBuilder.DropColumn(
                name: "visibility",
                table: "videos");

            migrationBuilder.DropColumn(
                name: "snapshot_version",
                table: "channels");

            migrationBuilder.DropColumn(
                name: "version",
                table: "channels");
        }
    }
}
