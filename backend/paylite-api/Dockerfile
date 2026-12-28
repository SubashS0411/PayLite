FROM maven:3.9-eclipse-temurin-25 AS build
WORKDIR /src
COPY pom.xml .
COPY paylite-bank/pom.xml paylite-bank/pom.xml
COPY paylite-api/pom.xml paylite-api/pom.xml
COPY paylite-api/src paylite-api/src
RUN mvn -pl paylite-api -DskipTests package

FROM eclipse-temurin:25-jre
WORKDIR /app
COPY --from=build /src/paylite-api/target/paylite-api-*.jar app.jar
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
