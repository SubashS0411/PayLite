FROM maven:3.9-eclipse-temurin-17 AS build
WORKDIR /src
COPY pom.xml .
COPY paylite-bank/pom.xml paylite-bank/pom.xml
COPY paylite-api/pom.xml paylite-api/pom.xml
COPY paylite-bank/src paylite-bank/src
RUN mvn -pl paylite-bank -DskipTests package

FROM eclipse-temurin:17-jre
WORKDIR /app
COPY --from=build /src/paylite-bank/target/paylite-bank-*.jar app.jar
EXPOSE 8081
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
