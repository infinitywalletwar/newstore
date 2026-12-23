# The React app's build (Vite), served by Nginx in one of two images. Compose names the target it builds.
FROM node:26.14.0-alpine AS build
WORKDIR /web
COPY package.json package-lock.json ./
# --ignore-scripts: no package's install script runs in the build; ADR 0037 lists the one package that has one.
RUN npm ci --ignore-scripts
COPY . ./
# Type-checks, bundles into /web/dist and fails over the first-load budget (build/bundle-budget.ts).
RUN npm run build

# front-door: Compose's front door (ADR 0024), Nginx with the OpenTelemetry module. It ends TLS, starts the trace and
# passes /api, /auth and the sign-in callbacks to the gateway.
FROM nginx:1.31.0-alpine-otel AS front-door
# The image has no openssl command; the entry script needs it to make the certificate.
RUN apk add --no-cache openssl
# The image's entrypoint runs every executable *.sh in /docker-entrypoint.d/ before nginx starts.
COPY --chmod=755 nginx/05-certificate.sh /docker-entrypoint.d/05-certificate.sh
RUN rm /etc/nginx/conf.d/default.conf
COPY nginx/nginx.conf /etc/nginx/nginx.conf
COPY nginx/snippets/ /etc/nginx/snippets/
COPY --from=build /web/dist /usr/share/nginx/html

# files: the cluster's web pods (ADR 0032). Only the app's files on plain HTTP; Envoy at the Gateway does TLS, the
# trace, the headers and the limits. The same Nginx release as front-door, without the OpenTelemetry module.
FROM nginx:1.31.0-alpine AS files
RUN rm /etc/nginx/conf.d/default.conf
COPY nginx/files.conf /etc/nginx/nginx.conf
COPY --from=build /web/dist /usr/share/nginx/html
# The image's nginx user, by number, so the pod's runAsNonRoot (the restricted pod security level) holds.
USER 101
EXPOSE 8080
