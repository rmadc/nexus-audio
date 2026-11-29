# Builds the NCLK1 clock server from source.
FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends cmake g++ make
WORKDIR /src
COPY CMakeLists.txt ./
COPY src ./src
RUN cmake -S . -B /build -DCMAKE_BUILD_TYPE=Release && cmake --build /build -j2

FROM debian:bookworm-slim
COPY --from=build /build/nexus-clock /usr/local/bin/nexus-clock
USER 65534:65534
# The healthcheck sends one real request to the server.
HEALTHCHECK --interval=30s --timeout=5s \
  CMD ["nexus-clock", "client", "--host", "127.0.0.1", "--count", "1"]
ENTRYPOINT ["nexus-clock"]
CMD ["server", "--port", "48790"]
