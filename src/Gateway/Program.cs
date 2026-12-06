using NewStore.Gateway.Auth;
using NewStore.Gateway.Proxy;
using NewStore.Gateway.Redis;
using NewStore.ServiceDefaults;

var builder = WebApplication.CreateBuilder(args);

builder.AddServiceDefaults();
builder.AddGatewayRedis();
builder.AddGatewayForwardedHeaders();
builder.AddGatewayAuth();
builder.AddGatewayProxy();

var app = builder.Build();

app.MapDefaultEndpoints();
app.UseGatewayForwardedHeaders();
app.UseAuthentication();
app.UseCsrfHeader();
app.UseAuthorization();

app.MapAuthEndpoints();
app.MapReverseProxy();
// A path under /api that no route lists is a 404 problem. Nginx serves the app (ADR 0024), so any other path is one too.
app.Map("/api/{**rest}", () => Problems.NotFound());
app.Map("/health/{**rest}", () => Problems.NotFound());
app.MapFallback(() => Problems.NotFound());

app.Run();
