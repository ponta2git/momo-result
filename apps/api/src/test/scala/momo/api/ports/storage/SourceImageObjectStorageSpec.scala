package momo.api.ports.storage

import java.io.{ByteArrayInputStream, InputStream}
import java.util.Arrays

import munit.FunSuite

import momo.api.domain.ids.ImageId
import momo.api.testing.TestImages

final class SourceImageObjectStorageSpec extends FunSuite:
  private val jpegKey = SourceImageObjectKey.fromString("images/test.jpg").fold(fail(_), identity)

  private def declared(bytes: Array[Byte]): SourceImageObjectMetadata =
    TestImages.validatedUpload(bytes).metadataFor(jpegKey).fold(e => fail(e.toString), identity)

  test("object keys are generated without account identifiers"):
    val imageId = ImageId.unsafeFromString("018f50e2-88aa-7d1d-a8a6-9f3f8cf58d90")
    val key = SourceImageObjectKey.forImage(imageId, "png").fold(fail(_), _.value)
    assert(key.matches(s"source-images/v1/[0-9a-f]{2}/${imageId.value}[.]png"))

  test("object keys reject URLs, traversal, and empty path segments"):
    val invalid = List(
      "",
      "/source-images/image.png",
      "https://example.invalid/image.png",
      "source-images/../image.png",
      "source-images//image.png",
    )

    invalid.zipWithIndex.foreach { (key, index) =>
      assert(
        SourceImageObjectKey.fromString(key).isLeft,
        s"accepted invalid object key case $index"
      )
    }

  test("rejects an oversized object without consuming the rest of the stream"):
    val bytes = Arrays.copyOf(TestImages.jpeg(1, 1), SourceImageObjectStorage.MaxUploadBytes + 2)
    val input = new ByteArrayInputStream(bytes)
    val result = SourceImageObject.read(jpegKey, input, None)

    assertEquals(result.swap.toOption, Some(SourceImageObjectFailure.IntegrityViolation))
    assertEquals(input.available(), 1, "stop after the first excess byte")

  test("reads a declared maximum-size image in short chunks and owns the verified result"):
    val jpeg = TestImages.jpeg(1, 1)
    val bytes = new Array[Byte](SourceImageObjectStorage.MaxUploadBytes)
    // Extend the scan data and keep the JPEG end marker at the declared boundary.
    System.arraycopy(jpeg, 0, bytes, 0, jpeg.length - 2)
    System.arraycopy(jpeg, jpeg.length - 2, bytes, bytes.length - 2, 2)
    val metadata = declared(bytes)
    val input = new InputStream:
      private val source = new ByteArrayInputStream(bytes)
      override def read(): Int = source.read()
      override def read(buffer: Array[Byte], offset: Int, length: Int): Int =
        source.read(buffer, offset, length.min(8192))

    val result = SourceImageObject.read(jpegKey, input, Some(metadata))
      .fold(e => fail(e.toString), identity)
    assertEquals(result.metadata, metadata)
    assert(Arrays.equals(result.bytes.toArray, bytes))
    bytes(0) = 0
    assertEquals(result.bytes(0), jpeg(0))

  test("rejects truncated and overlong bodies at the declared boundary"):
    val bytes = TestImages.jpeg(1, 1)
    val metadata = declared(bytes)
    for extra <- List(-1, 2) do
      val input = new ByteArrayInputStream(Arrays.copyOf(bytes, bytes.length + extra))
      val result = SourceImageObject.read(jpegKey, input, Some(metadata))
      assertEquals(result.swap.toOption, Some(SourceImageObjectFailure.IntegrityViolation))
      assertEquals(input.available(), (extra - 1).max(0))

  test("rejects invalid declarations before reading or allocating the image"):
    val bytes = TestImages.jpeg(1, 1)
    val metadata = declared(bytes)
    val other = SourceImageObjectKey.fromString("images/other.jpg").fold(fail(_), identity)
    val sizes = List(-1L, 0L, SourceImageObjectStorage.MaxUploadBytes.toLong + 1L, Long.MaxValue)
    for invalid <- metadata.copy(key = other) :: sizes.map(size => metadata.copy(sizeBytes = size))
    do
      val input = new ByteArrayInputStream(bytes)
      val result = SourceImageObject.read(jpegKey, input, Some(invalid))
      assertEquals(result.swap.toOption, Some(SourceImageObjectFailure.IntegrityViolation))
      assertEquals(input.available(), bytes.length)

  test("SHA-256 values require canonical lowercase hexadecimal encoding"):
    val valid = "a" * 64

    assertEquals(Sha256Hex.fromString(valid).map(_.value), Right(valid))
    assert(Sha256Hex.fromString("A" * 64).isLeft)
    assert(Sha256Hex.fromString("a" * 63).isLeft)
