# DGG DVR updater: keeps the index of streams up to date and pushes it to GitHub,
# from where Pages publishes the site. The repo itself lives in the /repo volume.
FROM python:3.12-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# yt-dlp (captions for chat timing) wants a JavaScript runtime for YouTube.
COPY --from=denoland/deno:bin-2.1.4 /deno /usr/local/bin/deno
RUN pip install --no-cache-dir "yt-dlp[default]==2026.8.19"
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh && useradd -m -u 1000 dvr && mkdir /repo && chown dvr /repo
USER dvr
# The volume may be owned by another uid (a bind mount, a restored backup): trust it.
RUN git config --global --add safe.directory /repo
ENV PYTHONUNBUFFERED=1 CAPTIONS_DIR=/repo/data/captions PORT=8080
EXPOSE 8080
ENTRYPOINT ["/entrypoint.sh"]
