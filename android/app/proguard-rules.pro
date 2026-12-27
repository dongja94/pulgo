# 웹 화면에서 부르는 다리 (PulgoNative) 의 메서드 이름을 지킨다
-keepclassmembers class com.begent.pulgo.NativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
