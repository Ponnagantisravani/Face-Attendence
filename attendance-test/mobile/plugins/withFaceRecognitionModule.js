const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

const FACE_CAPTURE_LOGIC_KT = `package com.attendancetest.app.face

import kotlin.math.abs
import kotlin.math.sqrt

data class LivenessStep(
  val passed: Boolean,
  val instruction: String,
  val progressPercent: Int
)

object FaceCaptureLogic {
  /**
   * Returns the index of the strictly largest face by bounding-box area, or -1 if empty.
   */
  fun pickLargestFaceIndex(areas: List<Float>): Int {
    if (areas.isEmpty()) return -1
    var bestIdx = 0
    var bestArea = areas[0]
    for (i in 1 until areas.size) {
      if (areas[i] > bestArea) {
        bestArea = areas[i]
        bestIdx = i
      }
    }
    return bestIdx
  }

  fun l2Normalize(vec: FloatArray): FloatArray {
    var sumSq = 0.0
    for (v in vec) {
      sumSq += (v * v).toDouble()
    }
    val norm = sqrt(sumSq).toFloat()
    if (norm <= 1e-12f || !norm.isFinite()) {
      return FloatArray(vec.size)
    }
    return FloatArray(vec.size) { i -> vec[i] / norm }
  }

  fun averageAndNormalize(vectors: List<FloatArray>, expectedDim: Int = 192): FloatArray {
    require(vectors.isNotEmpty()) { "At least one embedding vector is required." }
    val acc = FloatArray(expectedDim)
    for (vec in vectors) {
      require(vec.size == expectedDim) { "Expected $expectedDim dims, got \${vec.size}." }
      for (i in 0 until expectedDim) {
        acc[i] += vec[i]
      }
    }
    val count = vectors.size.toFloat()
    for (i in 0 until expectedDim) {
      acc[i] /= count
    }
    return l2Normalize(acc)
  }

  fun cosineSimilarity(a: FloatArray, b: FloatArray): Float {
    if (a.size != b.size || a.isEmpty()) return 0f
    var dot = 0.0
    var na = 0.0
    var nb = 0.0
    for (i in a.indices) {
      dot += (a[i] * b[i]).toDouble()
      na += (a[i] * a[i]).toDouble()
      nb += (b[i] * b[i]).toDouble()
    }
    val denom = sqrt(na) * sqrt(nb)
    return if (denom <= 1e-12) 0f else (dot / denom).toFloat()
  }
}

/**
 * Eye-blink liveness state machine using ML Kit eye-open probabilities:
 * open (>= 0.65) -> closed (<= 0.30) -> reopened (>= 0.60).
 */
class BlinkLivenessTracker(
  private val openThreshold: Float = 0.65f,
  private val closeThreshold: Float = 0.30f,
  private val reopenThreshold: Float = 0.60f
) {
  private var sawOpen = false
  private var sawClosed = false
  private var passed = false

  fun isPassed(): Boolean = passed

  fun update(leftEyeOpenProb: Float?, rightEyeOpenProb: Float?): LivenessStep {
    if (passed) {
      return LivenessStep(true, "Blink verified!", 100)
    }
    if (leftEyeOpenProb == null || rightEyeOpenProb == null) {
      return LivenessStep(false, "Center your face in the oval", if (sawOpen) 25 else 0)
    }
    val avgOpen = (leftEyeOpenProb + rightEyeOpenProb) / 2f

    if (!sawOpen) {
      if (avgOpen >= openThreshold) {
        sawOpen = true
        return LivenessStep(false, "Blink both eyes naturally", 35)
      }
      return LivenessStep(false, "Open your eyes and look straight", 10)
    }

    if (!sawClosed) {
      if (avgOpen <= closeThreshold) {
        sawClosed = true
        return LivenessStep(false, "Great! Now open your eyes", 70)
      }
      return LivenessStep(false, "Blink both eyes naturally", 35)
    }

    if (avgOpen >= reopenThreshold) {
      passed = true
      return LivenessStep(true, "Blink verified!", 100)
    }

    return LivenessStep(false, "Open your eyes to finish", 80)
  }
}

/**
 * Head-turn liveness state machine using ML Kit Euler Y on a MIRRORED upright front-camera frame:
 * - TURN_LEFT: user looks toward the LEFT edge of the screen (yaw <= -turnThresholdDeg)
 * - TURN_RIGHT: user looks toward the RIGHT edge of the screen (yaw >= +turnThresholdDeg)
 * Sequence: center (|yaw| <= 10) -> turned -> back to center (|yaw| <= 11).
 */
class HeadTurnLivenessTracker(
  private val direction: String,
  private val centerThresholdDeg: Float = 10f,
  private val turnThresholdDeg: Float = 14f,
  private val returnThresholdDeg: Float = 11f
) {
  private val expectLeft = direction.equals("TURN_LEFT", ignoreCase = true)
  private val label = if (expectLeft) "LEFT" else "RIGHT"
  private var sawCenter = false
  private var sawTurn = false
  private var passed = false

  fun isPassed(): Boolean = passed

  fun update(headEulerAngleY: Float?): LivenessStep {
    if (passed) {
      return LivenessStep(true, "Head turn verified!", 100)
    }
    if (headEulerAngleY == null) {
      return LivenessStep(false, "Center your face in the oval", 0)
    }

    if (!sawCenter) {
      if (abs(headEulerAngleY) <= centerThresholdDeg) {
        sawCenter = true
        return LivenessStep(false, "Turn your head slightly $label", 35)
      }
      return LivenessStep(false, "Look straight at the camera first", 10)
    }

    if (!sawTurn) {
      val turnedEnough = if (expectLeft) {
        headEulerAngleY <= -turnThresholdDeg
      } else {
        headEulerAngleY >= turnThresholdDeg
      }
      if (turnedEnough) {
        sawTurn = true
        return LivenessStep(false, "Great! Now look straight again", 75)
      }
      return LivenessStep(false, "Turn your head slightly $label", 35)
    }

    if (abs(headEulerAngleY) <= returnThresholdDeg) {
      passed = true
      return LivenessStep(true, "Head turn verified!", 100)
    }

    return LivenessStep(false, "Return your face to the center", 80)
  }
}
`;

const MOBILEFACENET_EMBEDDER_KT = `package com.attendancetest.app.face

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import org.tensorflow.lite.Interpreter
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.MappedByteBuffer
import java.nio.channels.FileChannel

/**
 * On-device MobileFaceNet TensorFlow Lite embedder.
 * Input: 112x112x3 FLOAT32 RGB normalized with (pixel - 127.5f) / 128.0f.
 * Output: 192-dimensional L2-normalized FLOAT32 unit vector.
 */
class MobileFaceNetEmbedder(context: Context, modelAssetName: String = MODEL_ASSET_NAME) {
  companion object {
    const val MODEL_ASSET_NAME = "mobilefacenet.tflite"
    const val INPUT_SIZE = 112
    const val EMBEDDING_DIM = 192
    private const val IMAGE_MEAN = 127.5f
    private const val IMAGE_STD = 128.0f
  }

  private val interpreter: Interpreter
  private val inputBuffer: ByteBuffer

  init {
    val modelBuffer = loadModelFile(context, modelAssetName)
    val options = Interpreter.Options().apply {
      setNumThreads(4)
    }
    interpreter = Interpreter(modelBuffer, options)

    val outputShape = interpreter.getOutputTensor(0).shape()
    val outDim = outputShape.lastOrNull() ?: 0
    require(outDim == EMBEDDING_DIM) {
      "Expected MobileFaceNet output dim $EMBEDDING_DIM, got $outDim"
    }

    inputBuffer = ByteBuffer.allocateDirect(4 * INPUT_SIZE * INPUT_SIZE * 3).apply {
      order(ByteOrder.nativeOrder())
    }
  }

  private fun loadModelFile(context: Context, assetName: String): MappedByteBuffer {
    context.assets.openFd(assetName).use { fd ->
      FileInputStream(fd.fileDescriptor).use { fis ->
        return fis.channel.map(
          FileChannel.MapMode.READ_ONLY,
          fd.startOffset,
          fd.declaredLength
        )
      }
    }
  }

  @Synchronized
  fun embed(faceBitmap: Bitmap): FloatArray {
    val scaled = if (faceBitmap.width == INPUT_SIZE && faceBitmap.height == INPUT_SIZE) {
      faceBitmap
    } else {
      Bitmap.createScaledBitmap(faceBitmap, INPUT_SIZE, INPUT_SIZE, true)
    }

    inputBuffer.rewind()
    val pixels = IntArray(INPUT_SIZE * INPUT_SIZE)
    scaled.getPixels(pixels, 0, INPUT_SIZE, 0, 0, INPUT_SIZE, INPUT_SIZE)

    for (pixel in pixels) {
      val r = ((Color.red(pixel)) - IMAGE_MEAN) / IMAGE_STD
      val g = ((Color.green(pixel)) - IMAGE_MEAN) / IMAGE_STD
      val b = ((Color.blue(pixel)) - IMAGE_MEAN) / IMAGE_STD
      inputBuffer.putFloat(r)
      inputBuffer.putFloat(g)
      inputBuffer.putFloat(b)
    }

    if (scaled !== faceBitmap) {
      scaled.recycle()
    }

    val output = Array(1) { FloatArray(EMBEDDING_DIM) }
    interpreter.run(inputBuffer, output)
    return FaceCaptureLogic.l2Normalize(output[0])
  }

  fun close() {
    try {
      interpreter.close()
    } catch (_: Exception) {
      // Ignore close error
    }
  }
}
`;

const FACE_BLUR_OVERLAY_VIEW_KT = `package com.attendancetest.app.face

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.view.View
import kotlin.math.max
import kotlin.math.min

/**
 * Renders the live mirrored front camera frame strictly in memory:
 * - Background and ALL secondary faces are blurred via fast downscale + box blur.
 * - ONLY the largest detected face (or a centered guide oval before lock-on) is sharp & bright.
 */
class FaceBlurOverlayView(context: Context) : View(context) {
  private var frameBitmap: Bitmap? = null
  private var blurredBitmap: Bitmap? = null
  private var largestFaceRect: RectF? = null

  private val imagePaint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val solidRingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = 6f
    color = Color.parseColor("#E3C766")
  }
  private val dashedRingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = 5f
    color = Color.parseColor("#E3C766")
    pathEffect = DashPathEffect(floatArrayOf(22f, 16f), 0f)
  }
  private val bgPaint = Paint().apply {
    color = Color.parseColor("#101814")
  }
  private val clipPath = Path()
  private val destRect = RectF()
  private val ovalRect = RectF()

  fun updateFrame(bitmap: Bitmap, largestRectInBitmap: RectF?) {
    val prevFrame = frameBitmap
    val prevBlur = blurredBitmap
    frameBitmap = bitmap
    blurredBitmap = createFastBlurredBitmap(bitmap)
    largestFaceRect = largestRectInBitmap?.let { RectF(it) }
    postInvalidate()

    if (prevFrame != null && prevFrame !== bitmap && !prevFrame.isRecycled) {
      prevFrame.recycle()
    }
    if (prevBlur != null && !prevBlur.isRecycled) {
      prevBlur.recycle()
    }
  }

  private fun createFastBlurredBitmap(src: Bitmap): Bitmap {
    val scale = 12
    val w = max(8, src.width / scale)
    val h = max(8, src.height / scale)
    val tiny = Bitmap.createScaledBitmap(src, w, h, true)
    val pixels = IntArray(w * h)
    val out = IntArray(w * h)
    tiny.getPixels(pixels, 0, w, 0, 0, w, h)

    // 2 fast 3x3 box-blur passes on the tiny buffer give a smooth bokeh blur
    repeat(2) {
      for (y in 0 until h) {
        val y0 = max(0, y - 1)
        val y1 = min(h - 1, y + 1)
        for (x in 0 until w) {
          val x0 = max(0, x - 1)
          val x1 = min(w - 1, x + 1)
          var sr = 0
          var sg = 0
          var sb = 0
          var cnt = 0
          for (yy in y0..y1) {
            val row = yy * w
            for (xx in x0..x1) {
              val c = pixels[row + xx]
              sr += Color.red(c)
              sg += Color.green(c)
              sb += Color.blue(c)
              cnt++
            }
          }
          out[y * w + x] = Color.rgb(sr / cnt, sg / cnt, sb / cnt)
        }
      }
      System.arraycopy(out, 0, pixels, 0, pixels.size)
    }

    val blurred = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    blurred.setPixels(pixels, 0, w, 0, 0, w, h)
    tiny.recycle()
    return blurred
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val vw = width.toFloat()
    val vh = height.toFloat()
    canvas.drawRect(0f, 0f, vw, vh, bgPaint)

    val sharp = frameBitmap ?: return
    val blur = blurredBitmap ?: sharp
    if (sharp.isRecycled || blur.isRecycled) return

    val bw = sharp.width.toFloat()
    val bh = sharp.height.toFloat()
    val coverScale = max(vw / bw, vh / bh)
    val drawW = bw * coverScale
    val drawH = bh * coverScale
    val left = (vw - drawW) / 2f
    val top = (vh - drawH) / 2f
    destRect.set(left, top, left + drawW, top + drawH)

    // 1. Draw blurred background and all secondary faces
    canvas.drawBitmap(blur, null, destRect, imagePaint)

    // 2. Compute sharp oval cutout (strictly largest detected face, or centered guide oval)
    val face = largestFaceRect
    if (face != null) {
      val cx = left + (face.centerX() * coverScale)
      val cy = top + (face.centerY() * coverScale)
      val rx = face.width() * coverScale * 0.64f
      val ry = face.height() * coverScale * 0.76f
      ovalRect.set(cx - rx, cy - ry, cx + rx, cy + ry)
    } else {
      val cx = vw / 2f
      val cy = vh * 0.48f
      val rx = min(vw * 0.34f, vh * 0.28f)
      val ry = rx * 1.28f
      ovalRect.set(cx - rx, cy - ry, cx + rx, cy + ry)
    }

    // 3. Draw sharp, unblurred region ONLY inside the oval cutout
    clipPath.reset()
    clipPath.addOval(ovalRect, Path.Direction.CW)
    canvas.save()
    canvas.clipPath(clipPath)
    canvas.drawBitmap(sharp, null, destRect, imagePaint)
    canvas.restore()

    // 4. Gold guide ring (solid when locked on largest face, dashed while searching)
    canvas.drawOval(ovalRect, if (face != null) solidRingPaint else dashedRingPaint)
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    frameBitmap?.let { if (!it.isRecycled) it.recycle() }
    blurredBitmap?.let { if (!it.isRecycled) it.recycle() }
    frameBitmap = null
    blurredBitmap = null
  }
}
`;

const FACE_CAPTURE_ACTIVITY_KT = `package com.attendancetest.app.face

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.util.Size
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.face.Face
import com.google.mlkit.vision.face.FaceDetection
import com.google.mlkit.vision.face.FaceDetector
import com.google.mlkit.vision.face.FaceDetectorOptions
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Full-screen front camera capture activity using CameraX ImageAnalysis (in-memory only —
 * zero ImageCapture, zero disk writes, zero photos saved), ML Kit face detection & liveness,
 * and on-device MobileFaceNet 192-d TensorFlow Lite embeddings.
 */
class FaceCaptureActivity : AppCompatActivity() {
  companion object {
    const val EXTRA_MODE = "mode"
    const val EXTRA_CHALLENGE = "challenge"
    const val EXTRA_TITLE = "title"
    const val EXTRA_SUBTITLE = "subtitle"

    const val RESULT_EMBEDDING = "embedding"
    const val RESULT_CHALLENGE = "livenessChallenge"
    const val RESULT_LIVENESS_PASSED = "livenessPassed"
    const val RESULT_MODEL_VERSION = "modelVersion"
    const val RESULT_ERROR_CODE = "errorCode"
    const val RESULT_ERROR_MESSAGE = "errorMessage"
  }

  private lateinit var overlayView: FaceBlurOverlayView
  private lateinit var titleText: TextView
  private lateinit var subtitleText: TextView
  private lateinit var instructionBadge: TextView
  private lateinit var faceMetaText: TextView
  private lateinit var progressBar: ProgressBar

  private var mode: String = "checkin"
  private var challenge: String = "BLINK"

  private var blinkTracker: BlinkLivenessTracker? = null
  private var headTurnTracker: HeadTurnLivenessTracker? = null
  private val collectedEmbeddings = mutableListOf<FloatArray>()
  private var requiredSamples = 2
  private var lastSampleTimeMs = 0L

  private var embedder: MobileFaceNetEmbedder? = null
  private var faceDetector: FaceDetector? = null
  private var cameraProvider: ProcessCameraProvider? = null
  private lateinit var cameraExecutor: ExecutorService

  private val processingFrame = AtomicBoolean(false)
  private val finished = AtomicBoolean(false)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    mode = intent.getStringExtra(EXTRA_MODE) ?: "checkin"
    challenge = intent.getStringExtra(EXTRA_CHALLENGE) ?: "BLINK"
    val title = intent.getStringExtra(EXTRA_TITLE) ?: "Face Verification"
    val subtitle = intent.getStringExtra(EXTRA_SUBTITLE)
      ?: "Largest face only • Background blurred • No photo saved"

    if (mode == "enroll") {
      requiredSamples = 3
    } else {
      requiredSamples = 2
      if (challenge == "TURN_LEFT" || challenge == "TURN_RIGHT") {
        headTurnTracker = HeadTurnLivenessTracker(challenge)
      } else {
        challenge = "BLINK"
        blinkTracker = BlinkLivenessTracker()
      }
    }

    buildUi(title, subtitle)

    cameraExecutor = Executors.newSingleThreadExecutor()

    try {
      embedder = MobileFaceNetEmbedder(applicationContext)
    } catch (e: Exception) {
      finishWithError("MODEL_LOAD_FAILED", "Could not load MobileFaceNet TFLite model: \${e.message}")
      return
    }

    val detectorOptions = FaceDetectorOptions.Builder()
      .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
      .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_ALL)
      .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_ALL)
      .setMinFaceSize(0.18f)
      .build()
    faceDetector = FaceDetection.getClient(detectorOptions)

    startFrontCamera()
  }

  private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

  private fun buildUi(title: String, subtitle: String) {
    val root = FrameLayout(this).apply {
      setBackgroundColor(Color.parseColor("#101814"))
    }

    overlayView = FaceBlurOverlayView(this)
    root.addView(
      overlayView,
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    )

    // Top GVPCEW header bar
    val topBar = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(Color.parseColor("#E6184734"))
      setPadding(dp(18), dp(42), dp(18), dp(14))
    }
    titleText = TextView(this).apply {
      text = title
      setTextColor(Color.WHITE)
      textSize = 20f
      typeface = Typeface.DEFAULT_BOLD
    }
    subtitleText = TextView(this).apply {
      text = subtitle
      setTextColor(Color.parseColor("#E3C766"))
      textSize = 12f
      setPadding(0, dp(3), 0, 0)
    }
    topBar.addView(titleText)
    topBar.addView(subtitleText)
    root.addView(
      topBar,
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.TOP
      )
    )

    // Bottom status panel
    val bottomCard = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(18), dp(16), dp(18), dp(28))
      background = GradientDrawable().apply {
        setColor(Color.parseColor("#F5F6F5EC"))
        cornerRadii = floatArrayOf(
          dp(20).toFloat(), dp(20).toFloat(),
          dp(20).toFloat(), dp(20).toFloat(),
          0f, 0f, 0f, 0f
        )
      }
    }

    instructionBadge = TextView(this).apply {
      text = if (mode == "enroll") {
        "Hold still & look straight at the camera"
      } else if (challenge == "TURN_LEFT") {
        "Turn your head slightly LEFT"
      } else if (challenge == "TURN_RIGHT") {
        "Turn your head slightly RIGHT"
      } else {
        "Blink both eyes naturally"
      }
      setTextColor(Color.parseColor("#184734"))
      textSize = 16f
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
    }

    faceMetaText = TextView(this).apply {
      text = "Waiting for face in oval..."
      setTextColor(Color.parseColor("#525C56"))
      textSize = 13f
      gravity = Gravity.CENTER
      setPadding(0, dp(4), 0, dp(10))
    }

    progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
      max = 100
      progress = 0
    }

    val cancelBtn = Button(this).apply {
      text = "Cancel"
      isAllCaps = false
      setTextColor(Color.parseColor("#184734"))
      textSize = 15f
      typeface = Typeface.DEFAULT_BOLD
      background = GradientDrawable().apply {
        setColor(Color.WHITE)
        setStroke(dp(1), Color.parseColor("#CBD2C7"))
        cornerRadius = dp(12).toFloat()
      }
      setOnClickListener {
        finishWithError("CANCELLED", "Face capture cancelled.")
      }
    }

    bottomCard.addView(instructionBadge)
    bottomCard.addView(faceMetaText)
    bottomCard.addView(
      progressBar,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(10)).apply {
        bottomMargin = dp(14)
      }
    )
    bottomCard.addView(
      cancelBtn,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46))
    )

    root.addView(
      bottomCard,
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.BOTTOM
      )
    )

    setContentView(root)
  }

  private fun startFrontCamera() {
    val future = ProcessCameraProvider.getInstance(this)
    future.addListener({
      if (finished.get()) return@addListener
      try {
        val provider = future.get()
        cameraProvider = provider

        val selector = if (provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA)) {
          CameraSelector.DEFAULT_FRONT_CAMERA
        } else {
          finishWithError("CAMERA_UNAVAILABLE", "Front camera is not available on this phone.")
          return@addListener
        }

        val resolutionSelector = ResolutionSelector.Builder()
          .setResolutionStrategy(
            ResolutionStrategy(
              Size(640, 480),
              ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
            )
          )
          .build()

        val analysis = ImageAnalysis.Builder()
          .setResolutionSelector(resolutionSelector)
          .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
          .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
          .build()

        analysis.setAnalyzer(cameraExecutor) { imageProxy ->
          analyzeFrame(imageProxy)
        }

        provider.unbindAll()
        provider.bindToLifecycle(this, selector, analysis)
      } catch (e: Exception) {
        finishWithError("CAMERA_UNAVAILABLE", "Could not start front camera: \${e.message}")
      }
    }, ContextCompat.getMainExecutor(this))
  }

  private fun analyzeFrame(imageProxy: ImageProxy) {
    if (finished.get() || !processingFrame.compareAndSet(false, true)) {
      imageProxy.close()
      return
    }

    val detector = faceDetector
    if (detector == null) {
      processingFrame.set(false)
      imageProxy.close()
      return
    }

    val mirroredBitmap: Bitmap
    try {
      val raw = imageProxy.toBitmap()
      val rotation = imageProxy.imageInfo.rotationDegrees.toFloat()
      val matrix = Matrix().apply {
        postRotate(rotation)
        postScale(-1f, 1f)
      }
      mirroredBitmap = Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, matrix, true)
      if (mirroredBitmap !== raw) {
        raw.recycle()
      }
    } catch (_: Exception) {
      processingFrame.set(false)
      imageProxy.close()
      return
    } finally {
      imageProxy.close()
    }

    val inputImage = InputImage.fromBitmap(mirroredBitmap, 0)
    detector.process(inputImage)
      .addOnSuccessListener { faces ->
        if (finished.get()) {
          mirroredBitmap.recycle()
          processingFrame.set(false)
          return@addOnSuccessListener
        }
        handleDetectedFaces(mirroredBitmap, faces)
      }
      .addOnFailureListener {
        if (!finished.get()) {
          overlayView.updateFrame(mirroredBitmap, null)
          runOnUiThread {
            faceMetaText.text = "Hold steady in clear lighting..."
          }
        } else {
          mirroredBitmap.recycle()
        }
        processingFrame.set(false)
      }
  }

  private fun handleDetectedFaces(mirroredBitmap: Bitmap, faces: List<Face>) {
    if (faces.isEmpty()) {
      overlayView.updateFrame(mirroredBitmap, null)
      runOnUiThread {
        faceMetaText.text = "No face detected — center your face in the oval"
      }
      processingFrame.set(false)
      return
    }

    // Pick strictly the largest face by bounding box area
    val areas = faces.map { (it.boundingBox.width() * it.boundingBox.height()).toFloat() }
    val largestIdx = FaceCaptureLogic.pickLargestFaceIndex(areas)
    val largest = faces[largestIdx]
    val boxRect = RectF(largest.boundingBox)
    overlayView.updateFrame(mirroredBitmap, boxRect)

    val otherCount = faces.size - 1
    val metaLine = if (otherCount > 0) {
      "Largest face selected • $otherCount other face blurred"
    } else {
      "Face detected • Background blurred"
    }

    if (mode == "enroll") {
      runOnUiThread {
        faceMetaText.text = "$metaLine • Sample \${collectedEmbeddings.size}/$requiredSamples"
      }
      tryCaptureEmbeddingSample(mirroredBitmap, largest, isEnroll = true)
    } else {
      val step = if (blinkTracker != null) {
        blinkTracker!!.update(largest.leftEyeOpenProbability, largest.rightEyeOpenProbability)
      } else {
        headTurnTracker!!.update(largest.headEulerAngleY)
      }

      runOnUiThread {
        instructionBadge.text = step.instruction
        if (!step.passed) {
          progressBar.progress = (step.progressPercent * 0.65f).toInt()
          faceMetaText.text = metaLine
        } else {
          faceMetaText.text = "$metaLine • Capturing vector \${collectedEmbeddings.size}/$requiredSamples"
        }
      }

      if (step.passed) {
        tryCaptureEmbeddingSample(mirroredBitmap, largest, isEnroll = false)
      }
    }

    processingFrame.set(false)
  }

  private fun tryCaptureEmbeddingSample(mirroredBitmap: Bitmap, face: Face, isEnroll: Boolean) {
    val now = System.currentTimeMillis()
    if (now - lastSampleTimeMs < 240L) return

    // Wait for a reasonably frontal pose so the embedding is crisp & accurate
    val yaw = abs(face.headEulerAngleY)
    val pitch = abs(face.headEulerAngleX)
    if (yaw > 18f || pitch > 18f) {
      runOnUiThread {
        instructionBadge.text = "Look straight at the camera"
      }
      return
    }

    val model = embedder ?: return
    val crop = cropFaceBitmap(mirroredBitmap, face.boundingBox, face.headEulerAngleZ) ?: return
    lastSampleTimeMs = now

    try {
      val vec = model.embed(crop)
      collectedEmbeddings.add(vec)
    } catch (_: Exception) {
      // Skip transient frame
    } finally {
      if (!crop.isRecycled) crop.recycle()
    }

    val basePct = if (isEnroll) 0 else 65
    val spanPct = if (isEnroll) 100 else 35
    val pct = basePct + ((collectedEmbeddings.size.toFloat() / requiredSamples) * spanPct).toInt()
    runOnUiThread {
      progressBar.progress = min(100, pct)
    }

    if (collectedEmbeddings.size >= requiredSamples && finished.compareAndSet(false, true)) {
      val finalVector = FaceCaptureLogic.averageAndNormalize(collectedEmbeddings, MobileFaceNetEmbedder.EMBEDDING_DIM)
      val out = Intent().apply {
        putExtra(RESULT_EMBEDDING, finalVector)
        putExtra(RESULT_CHALLENGE, if (isEnroll) "BLINK" else challenge)
        putExtra(RESULT_LIVENESS_PASSED, true)
        putExtra(RESULT_MODEL_VERSION, "mobilefacenet-v1")
      }
      setResult(Activity.RESULT_OK, out)
      finish()
    }
  }

  private fun cropFaceBitmap(src: Bitmap, box: Rect, rollDeg: Float): Bitmap? {
    if (src.isRecycled) return null
    val padX = (box.width() * 0.12f).toInt()
    val padY = (box.height() * 0.14f).toInt()
    val left = max(0, box.left - padX)
    val top = max(0, box.top - padY)
    val right = min(src.width, box.right + padX)
    val bottom = min(src.height, box.bottom + padY)
    val w = right - left
    val h = bottom - top
    if (w < 32 || h < 32) return null

    val cropped = Bitmap.createBitmap(src, left, top, w, h)
    if (abs(rollDeg) < 3f) {
      return cropped
    }
    val m = Matrix().apply { postRotate(-rollDeg) }
    val leveled = Bitmap.createBitmap(cropped, 0, 0, cropped.width, cropped.height, m, true)
    if (leveled !== cropped) {
      cropped.recycle()
    }
    return leveled
  }

  private fun finishWithError(code: String, message: String) {
    if (!finished.compareAndSet(false, true)) return
    val out = Intent().apply {
      putExtra(RESULT_ERROR_CODE, code)
      putExtra(RESULT_ERROR_MESSAGE, message)
    }
    setResult(Activity.RESULT_CANCELED, out)
    finish()
  }

  override fun onDestroy() {
    super.onDestroy()
    try {
      cameraProvider?.unbindAll()
    } catch (_: Exception) {
    }
    try {
      faceDetector?.close()
    } catch (_: Exception) {
    }
    embedder?.close()
    if (::cameraExecutor.isInitialized) {
      cameraExecutor.shutdownNow()
    }
  }
}
`;

const FACE_RECOGNITION_MODULE_KT = `package com.attendancetest.app.face

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap

class FaceRecognitionModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  companion object {
    private const val REQUEST_CODE_FACE_CAPTURE = 41073
  }

  private var pendingPromise: Promise? = null

  private val activityEventListener = object : BaseActivityEventListener() {
    override fun onActivityResult(
      activity: Activity?,
      requestCode: Int,
      resultCode: Int,
      data: Intent?
    ) {
      if (requestCode != REQUEST_CODE_FACE_CAPTURE) return
      val promise = pendingPromise ?: return
      pendingPromise = null

      if (resultCode == Activity.RESULT_OK && data != null) {
        val vec = data.getFloatArrayExtra(FaceCaptureActivity.RESULT_EMBEDDING)
        if (vec == null || vec.size != MobileFaceNetEmbedder.EMBEDDING_DIM) {
          promise.reject("INVALID_EMBEDDING", "Could not generate 192-value face embedding.")
          return
        }
        val arr = Arguments.createArray()
        for (v in vec) {
          arr.pushDouble(v.toDouble())
        }
        val res = Arguments.createMap().apply {
          putArray("embedding", arr)
          putString("livenessChallenge", data.getStringExtra(FaceCaptureActivity.RESULT_CHALLENGE) ?: "BLINK")
          putBoolean("livenessPassed", data.getBooleanExtra(FaceCaptureActivity.RESULT_LIVENESS_PASSED, false))
          putString("modelVersion", data.getStringExtra(FaceCaptureActivity.RESULT_MODEL_VERSION) ?: "mobilefacenet-v1")
        }
        promise.resolve(res)
      } else {
        val code = data?.getStringExtra(FaceCaptureActivity.RESULT_ERROR_CODE) ?: "CANCELLED"
        val msg = data?.getStringExtra(FaceCaptureActivity.RESULT_ERROR_MESSAGE) ?: "Face capture cancelled."
        promise.reject(code, msg)
      }
    }
  }

  init {
    reactContext.addActivityEventListener(activityEventListener)
  }

  override fun getName(): String = "FaceRecognition"

  @ReactMethod
  fun startFaceCapture(options: ReadableMap, promise: Promise) {
    val activity = currentActivity
    if (activity == null) {
      promise.reject("NO_ACTIVITY", "App window is not active.")
      return
    }

    val camGranted = ContextCompat.checkSelfPermission(
      reactContext,
      Manifest.permission.CAMERA
    ) == PackageManager.PERMISSION_GRANTED
    if (!camGranted) {
      promise.reject("CAMERA_PERMISSION_DENIED", "Camera permission is required for face verification.")
      return
    }

    if (pendingPromise != null) {
      promise.reject("CAPTURE_BUSY", "Face camera is already open.")
      return
    }

    pendingPromise = promise

    val intent = Intent(activity, FaceCaptureActivity::class.java).apply {
      putExtra(FaceCaptureActivity.EXTRA_MODE, if (options.hasKey("mode")) options.getString("mode") else "checkin")
      putExtra(FaceCaptureActivity.EXTRA_CHALLENGE, if (options.hasKey("challenge")) options.getString("challenge") else "BLINK")
      putExtra(FaceCaptureActivity.EXTRA_TITLE, if (options.hasKey("title")) options.getString("title") else "Face Verification")
      putExtra(FaceCaptureActivity.EXTRA_SUBTITLE, if (options.hasKey("subtitle")) options.getString("subtitle") else "Largest face only • Background blurred • No photo saved")
    }

    try {
      activity.startActivityForResult(intent, REQUEST_CODE_FACE_CAPTURE)
    } catch (e: Exception) {
      pendingPromise = null
      promise.reject("LAUNCH_FAILED", e.message ?: "Failed to launch face capture camera.")
    }
  }

  override fun invalidate() {
    super.invalidate()
    reactContext.removeActivityEventListener(activityEventListener)
    pendingPromise = null
  }
}
`;

const FACE_RECOGNITION_PACKAGE_KT = `package com.attendancetest.app.face

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class FaceRecognitionPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(FaceRecognitionModule(reactContext))

  override fun createViewManagers(
    reactContext: ReactApplicationContext
  ): List<ViewManager<*, *>> = emptyList()
}
`;

const FACE_CAPTURE_LOGIC_TEST_KT = `package com.attendancetest.app.face

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class FaceCaptureLogicTest {
  @Test
  fun pickLargestFaceIndex_returnsLargestArea() {
    assertEquals(-1, FaceCaptureLogic.pickLargestFaceIndex(emptyList()))
    assertEquals(1, FaceCaptureLogic.pickLargestFaceIndex(listOf(1200f, 4500f, 2300f)))
    assertEquals(0, FaceCaptureLogic.pickLargestFaceIndex(listOf(9000f, 3000f)))
  }

  @Test
  fun l2Normalize_producesUnitLengthVector() {
    val norm = FaceCaptureLogic.l2Normalize(floatArrayOf(3f, 4f))
    assertEquals(0.6f, norm[0], 1e-5f)
    assertEquals(0.8f, norm[1], 1e-5f)
    assertEquals(1.0f, FaceCaptureLogic.cosineSimilarity(norm, norm), 1e-5f)
  }

  @Test
  fun averageAndNormalize_supports192DimVectors() {
    val v1 = FloatArray(192) { if (it == 0) 2f else 0f }
    val v2 = FloatArray(192) { if (it == 0) 6f else 0f }
    val avg = FaceCaptureLogic.averageAndNormalize(listOf(v1, v2), 192)
    assertEquals(192, avg.size)
    assertEquals(1.0f, avg[0], 1e-5f)
    assertEquals(0.0f, avg[1], 1e-5f)
  }

  @Test
  fun blinkLivenessTracker_requiresOpenClosedOpenSequence() {
    val tracker = BlinkLivenessTracker()
    assertFalse(tracker.update(0.2f, 0.2f).passed) // starts closed — ignored
    assertFalse(tracker.update(0.9f, 0.85f).passed) // open
    assertFalse(tracker.update(0.15f, 0.2f).passed) // closed
    val finalStep = tracker.update(0.88f, 0.86f) // reopened
    assertTrue(finalStep.passed)
    assertEquals(100, finalStep.progressPercent)
  }

  @Test
  fun headTurnLivenessTracker_detectsLeftAndRightTurns() {
    val left = HeadTurnLivenessTracker("TURN_LEFT")
    assertFalse(left.update(0f).passed) // centered
    assertFalse(left.update(20f).passed) // wrong direction
    assertFalse(left.update(-18f).passed) // turned left
    assertTrue(left.update(2f).passed) // back to center

    val right = HeadTurnLivenessTracker("TURN_RIGHT")
    assertFalse(right.update(1f).passed) // centered
    assertFalse(right.update(-20f).passed) // wrong direction
    assertFalse(right.update(19f).passed) // turned right
    assertTrue(right.update(-1f).passed) // back to center
    assertTrue(abs(FaceCaptureLogic.cosineSimilarity(floatArrayOf(1f, 0f), floatArrayOf(0f, 1f))) < 1e-5f)
  }
}
`;

function withFaceRecognitionModule(config) {
  // 1. Copy mobilefacenet.tflite into Android assets & write Kotlin source + JUnit test
  config = withDangerousMod(config, [
    'android',
    async modConfig => {
      const root = modConfig.modRequest.projectRoot;
      const androidRoot = modConfig.modRequest.platformProjectRoot;

      const modelSrc = path.join(root, 'assets', 'models', 'mobilefacenet.tflite');
      const assetsDir = path.join(androidRoot, 'app', 'src', 'main', 'assets');
      fs.mkdirSync(assetsDir, { recursive: true });
      if (!fs.existsSync(modelSrc)) {
        throw new Error(`Missing TFLite model at ${modelSrc}`);
      }
      fs.copyFileSync(modelSrc, path.join(assetsDir, 'mobilefacenet.tflite'));

      const srcDir = path.join(
        androidRoot,
        'app',
        'src',
        'main',
        'java',
        'com',
        'attendancetest',
        'app',
        'face'
      );
      fs.mkdirSync(srcDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, 'FaceCaptureLogic.kt'), FACE_CAPTURE_LOGIC_KT, 'utf8');
      fs.writeFileSync(path.join(srcDir, 'MobileFaceNetEmbedder.kt'), MOBILEFACENET_EMBEDDER_KT, 'utf8');
      fs.writeFileSync(path.join(srcDir, 'FaceBlurOverlayView.kt'), FACE_BLUR_OVERLAY_VIEW_KT, 'utf8');
      fs.writeFileSync(path.join(srcDir, 'FaceCaptureActivity.kt'), FACE_CAPTURE_ACTIVITY_KT, 'utf8');
      fs.writeFileSync(path.join(srcDir, 'FaceRecognitionModule.kt'), FACE_RECOGNITION_MODULE_KT, 'utf8');
      fs.writeFileSync(path.join(srcDir, 'FaceRecognitionPackage.kt'), FACE_RECOGNITION_PACKAGE_KT, 'utf8');

      const testDir = path.join(
        androidRoot,
        'app',
        'src',
        'test',
        'java',
        'com',
        'attendancetest',
        'app',
        'face'
      );
      fs.mkdirSync(testDir, { recursive: true });
      fs.writeFileSync(path.join(testDir, 'FaceCaptureLogicTest.kt'), FACE_CAPTURE_LOGIC_TEST_KT, 'utf8');

      return modConfig;
    },
  ]);

  // 2. Register FaceRecognitionPackage in MainApplication
  config = withMainApplication(config, modConfig => {
    let contents = modConfig.modResults.contents;
    if (modConfig.modResults.language === 'kt') {
      const importLine = 'import com.attendancetest.app.face.FaceRecognitionPackage';
      if (!contents.includes(importLine)) {
        contents = contents.replace(/(package\s+[\w.]+\s*\r?\n)/, `$1${importLine}\n`);
      }
      if (
        !contents.includes('add(FaceRecognitionPackage())') &&
        !contents.includes('packages.add(FaceRecognitionPackage())')
      ) {
        if (/PackageList\(this\)\.packages\.apply\s*\{/.test(contents)) {
          contents = contents.replace(
            /(PackageList\(this\)\.packages\.apply\s*\{)/,
            `$1\n          add(FaceRecognitionPackage())`
          );
        } else if (/val\s+packages\s*=\s*PackageList\(this\)\.packages/.test(contents)) {
          contents = contents.replace(
            /(val\s+packages\s*=\s*PackageList\(this\)\.packages)/,
            `$1\n            packages.add(FaceRecognitionPackage())`
          );
        }
      }
    }
    modConfig.modResults.contents = contents;
    return modConfig;
  });

  // 3. Add CAMERA permission, front camera feature, and FaceCaptureActivity
  config = withAndroidManifest(config, modConfig => {
    const manifest = modConfig.modResults.manifest;
    manifest['uses-permission'] = manifest['uses-permission'] || [];
    const hasCam = manifest['uses-permission'].some(
      item => item && item.$ && item.$['android:name'] === 'android.permission.CAMERA'
    );
    if (!hasCam) {
      manifest['uses-permission'].push({ $: { 'android:name': 'android.permission.CAMERA' } });
    }

    manifest['uses-feature'] = manifest['uses-feature'] || [];
    const hasFront = manifest['uses-feature'].some(
      item => item && item.$ && item.$['android:name'] === 'android.hardware.camera.front'
    );
    if (!hasFront) {
      manifest['uses-feature'].push({
        $: { 'android:name': 'android.hardware.camera.front', 'android:required': 'false' },
      });
    }

    const app = manifest.application?.[0];
    if (app) {
      app.activity = app.activity || [];
      const hasActivity = app.activity.some(
        item => item && item.$ && item.$['android:name'] === '.face.FaceCaptureActivity'
      );
      if (!hasActivity) {
        app.activity.push({
          $: {
            'android:name': '.face.FaceCaptureActivity',
            'android:exported': 'false',
            'android:screenOrientation': 'portrait',
            'android:theme': '@style/Theme.AppCompat.Light.NoActionBar',
          },
        });
      }
    }

    return modConfig;
  });

  // 4. Add noCompress 'tflite' + CameraX, ML Kit Face Detection, TFLite & JUnit deps
  config = withAppBuildGradle(config, modConfig => {
    let gradle = modConfig.modResults.contents;

    if (!gradle.includes("noCompress += 'tflite'") && !gradle.includes('noCompress "tflite"')) {
      gradle = gradle.replace(
        /(androidResources\s*\{)/,
        `$1\n        noCompress += 'tflite'`
      );
    }

    const depBlock = `
    // Phase 3: CameraX + ML Kit Face Detection + On-device TensorFlow Lite (MobileFaceNet)
    implementation("androidx.camera:camera-core:1.4.1")
    implementation("androidx.camera:camera-camera2:1.4.1")
    implementation("androidx.camera:camera-lifecycle:1.4.1")
    implementation("com.google.mlkit:face-detection:16.1.7")
    implementation("org.tensorflow:tensorflow-lite:2.16.1")
    testImplementation("junit:junit:4.13.2")`;

    if (!gradle.includes('org.tensorflow:tensorflow-lite:2.16.1')) {
      gradle = gradle.replace(
        /(dependencies\s*\{)/,
        `$1${depBlock}\n`
      );
    }

    modConfig.modResults.contents = gradle;
    return modConfig;
  });

  return config;
}

module.exports = withFaceRecognitionModule;
