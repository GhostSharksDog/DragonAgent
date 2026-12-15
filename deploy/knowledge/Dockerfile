FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
COPY pom.xml .
COPY Parser.java .
RUN mvn -B -DskipTests package

FROM eclipse-temurin:21-jre-jammy
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-eng && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/parser.jar /opt/parser.jar
USER 65534:65534
ENTRYPOINT ["java","-Xmx448m","-XX:ActiveProcessorCount=2","-Djava.awt.headless=true","-jar","/opt/parser.jar"]
