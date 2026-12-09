# The front door (ADR 0024): the Angular build, served by Nginx with the OpenTelemetry module.
FROM node:26.14.0-alpine AS build
WORKDIR /web
COPY package.json package-lock.json ./
RUN npm ci
COPY . ./
RUN npm run build

FROM nginx:1.31.0-alpine-otel
# The image has no openssl command; the entry script needs it to make the certificate.
RUN apk add --no-cache openssl
# The image's entrypoint runs every executable *.sh in /docker-entrypoint.d/ before nginx starts.
COPY --chmod=755 nginx/05-certificate.sh /docker-entrypoint.d/05-certificate.sh
RUN rm /etc/nginx/conf.d/default.conf
COPY nginx/nginx.conf /etc/nginx/nginx.conf
COPY nginx/snippets/ /etc/nginx/snippets/
COPY --from=build /web/dist/web/browser /usr/share/nginx/html
