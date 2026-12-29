import java.net.URI
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

val origin = providers.gradleProperty("dsh.origin").get()
val originUri = URI(origin)

val signing = rootProject.file(".signing/signing.properties").takeIf { it.exists() }?.let { file ->
    Properties().apply { file.inputStream().use(::load) }
}

android {
    namespace = "dev.haelp.dsh"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "dev.haelp.dsh"
        minSdk = 31
        targetSdk = 36
        versionCode = 3
        versionName = "0.2.1"
        buildConfigField("String", "ORIGIN", "\"$origin\"")
        manifestPlaceholders["originScheme"] = originUri.scheme
        manifestPlaceholders["originHost"] = originUri.host
        manifestPlaceholders["cleartext"] = (originUri.scheme == "http").toString()
        resValue(
            "string",
            "asset_statements",
            """[{\"relation\":[\"delegate_permission/common.handle_all_urls\"],\"target\":{\"namespace\":\"web\",\"site\":\"$origin\"}}]""",
        )
    }

    signingConfigs {
        if (signing != null) {
            create("release") {
                storeFile = rootProject.file(".signing/release.p12")
                storeType = "PKCS12"
                storePassword = signing.getProperty("password")
                keyAlias = "dsh"
                keyPassword = signing.getProperty("password")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }

    buildFeatures {
        buildConfig = true
        compose = true
        resValues = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging.resources.excludes += "/META-INF/{AL2.0,LGPL2.1,DEPENDENCIES}"
}

// The push connector asks for desktop Tink, which clashes with the Android build of it.
configurations.configureEach {
    resolutionStrategy.dependencySubstitution {
        substitute(module("com.google.crypto.tink:tink")).using(module("com.google.crypto.tink:tink-android:1.20.0"))
    }
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.activity.compose)
    implementation(libs.android.browser.helper)
    implementation(libs.biometric)
    implementation(libs.browser)
    implementation(libs.compose.material3)
    implementation(libs.core.ktx)
    implementation(libs.core.splashscreen)
    implementation(libs.glance.appwidget)
    implementation(libs.glance.material3)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.okhttp)
    implementation(libs.serialization.json)
    implementation(libs.unifiedpush.connector)
    implementation(libs.unifiedpush.fcm)
    implementation(libs.work.runtime)
    testImplementation(libs.junit)
}
