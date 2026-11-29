FROM node:22-alpine AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm test && npm run build

FROM caddy:2.9-alpine

COPY --from=build /app/dist /srv/test
COPY Caddyfile /etc/caddy/Caddyfile

EXPOSE 80
