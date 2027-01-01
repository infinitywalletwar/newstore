using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace NewStore.Orders.Migrations
{
    /// <inheritdoc />
    public partial class UniqueReservation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateIndex(
                name: "ix_orders_reservation_id",
                table: "orders",
                column: "reservation_id",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ix_orders_reservation_id",
                table: "orders");
        }
    }
}
