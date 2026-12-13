FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV DATA_DIR=/app/data

COPY . .

RUN mkdir -p /app/data
EXPOSE 4180

CMD ["npm", "start"]
