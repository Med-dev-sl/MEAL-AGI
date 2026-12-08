FROM node:22-bookworm-slim AS dependencies

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci
COPY . .

FROM dependencies AS backend

EXPOSE 3001
CMD ["npm", "run", "server"]

FROM dependencies AS frontend

EXPOSE 5173
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0"]
