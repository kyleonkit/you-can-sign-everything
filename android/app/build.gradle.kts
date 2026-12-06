import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// One version for the desktop app and the Android app: read it from the repo's package.json.
val repoRoot = rootProject.projectDir.parentFile
@Suppress("UNCHECKED_CAST")
val pkg = groovy.json.JsonSlurper().parse(File(repoRoot, "package.json")) as Map<String, Any>
val appVersion = pkg["version"] as String
val (vMaj, vMin, vPatch) = appVersion.split(".").map { it.toInt() }

// Release signing key lives next to this file and is never committed (see .gitignore).
val keyProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

// The web UI is the desktop app's renderer/ plus the few node_modules files it loads.
val webOut = layout.buildDirectory.dir("generated/webassets")
val copyWeb by tasks.registering(Sync::class) {
    into(webOut.map { it.dir("www") })
    from(File(repoRoot, "renderer")) { into("renderer") }
    from(File(repoRoot, "node_modules/pdfjs-dist/legacy/build")) {
        include("pdf.min.js", "pdf.worker.min.js")
        into("node_modules/pdfjs-dist/legacy/build")
    }
    from(File(repoRoot, "node_modules/pdf-lib/dist")) {
        include("pdf-lib.min.js")
        into("node_modules/pdf-lib/dist")
    }
    from(File(repoRoot, "node_modules/@fontsource/dancing-script/files")) {
        include("dancing-script-latin-700-normal.woff2")
        into("node_modules/@fontsource/dancing-script/files")
    }
}

android {
    namespace = "com.geniusapps.youcansigneverything"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.geniusapps.youcansigneverything"
        minSdk = 29
        targetSdk = 34
        versionCode = vMaj * 10000 + vMin * 100 + vPatch
        versionName = appVersion
    }

    signingConfigs {
        create("release") {
            if (keyProps.isNotEmpty()) {
                storeFile = rootProject.file(keyProps.getProperty("storeFile"))
                storePassword = keyProps.getProperty("storePassword")
                keyAlias = keyProps.getProperty("keyAlias")
                keyPassword = keyProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }

    sourceSets["main"].assets.srcDir(webOut)

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
    // lint's release check crashes on the Java 25 that ships with Android Studio
    lint {
        checkReleaseBuilds = false
        abortOnError = false
    }
}

tasks.named("preBuild") { dependsOn(copyWeb) }

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.0")
    implementation("androidx.webkit:webkit:1.11.0")
}
