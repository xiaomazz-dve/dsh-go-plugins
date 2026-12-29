plugins {
    id("com.android.application")
    id("com.chaquo.python")
}

val releaseKeystorePath = System.getenv("DAILYMIND_RELEASE_KEYSTORE").orEmpty()
val releaseKeystorePassword = System.getenv("DAILYMIND_RELEASE_KEYSTORE_PASSWORD").orEmpty()
val releaseKeyAlias = System.getenv("DAILYMIND_RELEASE_KEY_ALIAS").orEmpty()
val releaseKeyPassword = System.getenv("DAILYMIND_RELEASE_KEY_PASSWORD").orEmpty()

android {
    namespace = "com.xiaomazz.dailymind"
    compileSdk = 36
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "com.xiaomazz.dailymind"
        minSdk = 26
        targetSdk = 36
        versionCode = 7
        versionName = "2.0.2"
        ndk {
            abiFilters += "arm64-v8a"
        }
    }

    signingConfigs {
        if (releaseKeystorePath.isNotBlank()) {
            create("release") {
                storeFile = file(releaseKeystorePath)
                storePassword = releaseKeystorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            if (releaseKeystorePath.isNotBlank()) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.work:work-runtime:2.9.1")
    implementation("androidx.documentfile:documentfile:1.0.1")
}

chaquopy {
    defaultConfig {
        version = "3.12"
        pip {
            // Android 内嵌 Python 缺时区数据库；装上 tzdata，同时后端对 Asia/Shanghai 也有兜底。
            install("tzdata")
        }
    }
}

// 把 local-daily-mind/backend 的 Python 后端与 Web 前端同步进 app 模块，
// 单一来源，避免两份代码漂移。preBuild 时自动执行。
val backendDir = rootProject.file("../local-daily-mind/backend")

tasks.register("syncBackend") {
    group = "build"
    description = "从 local-daily-mind/backend 同步 Python 后端与 Web 前端"
    val pythonDest = file("src/main/python")
    val assetsDest = file("src/main/assets/app")
    inputs.dir(backendDir)
    outputs.dir(pythonDest)
    doLast {
        delete(pythonDest)
        delete(assetsDest)
        copy {
            from(backendDir) {
                include("*.py")
                include("adapters/*.py")
                exclude("**/__pycache__/**")
            }
            into(pythonDest)
        }
        copy {
            from(File(backendDir, "app"))
            into(assetsDest)
        }
    }
}

// syncBackend 生成 src/main/python 与 src/main/assets/app，让消费这些输出的任务显式依赖它，
// 避免 Gradle 8 的 implicit dependency 校验报错。
tasks.matching {
    it.name.startsWith("merge") &&
        (it.name.contains("PythonSources") || it.name.contains("Assets"))
}.configureEach {
    dependsOn("syncBackend")
}
tasks.named("preBuild") {
    dependsOn("syncBackend")
}

// 正式发布必须使用长期保留的发布密钥签名；缺少配置时不要悄悄产出未签名 APK。
tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    doFirst {
        if (releaseKeystorePath.isBlank() || releaseKeystorePassword.isBlank() ||
            releaseKeyAlias.isBlank() || releaseKeyPassword.isBlank()) {
            throw GradleException(
                "缺少发布签名配置：请设置 DAILYMIND_RELEASE_KEYSTORE、DAILYMIND_RELEASE_KEYSTORE_PASSWORD、" +
                    "DAILYMIND_RELEASE_KEY_ALIAS、DAILYMIND_RELEASE_KEY_PASSWORD"
            )
        }
    }
}
