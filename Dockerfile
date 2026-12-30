FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates
WORKDIR /app
COPY server.js app.js index.html ./
RUN mkdir renders && chown node renders
USER node
CMD ["node","server.js"]
