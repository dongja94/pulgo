plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.begent.pulgo"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.begent.pulgo"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
        // 서버 주소 (다른 서버로 빌드하려면 -PpulgoUrl=https://... )
        val url = (project.findProperty("pulgoUrl") as String?) ?: "https://pulgo.begentgroup.com"
        buildConfigField("String", "SERVER_URL", "\"$url\"")
        manifestPlaceholders["pulgoHost"] = url.removePrefix("https://").removePrefix("http://").substringBefore('/').substringBefore(':')
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // 가족·친구용 배포: debug 키로 서명 (assetlinks.json 의 지문과 같아야 링크가 앱으로 열림)
            signingConfig = signingConfigs.getByName("debug")
        }
    }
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
}

dependencies {
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.webkit:webkit:1.14.0")
}
