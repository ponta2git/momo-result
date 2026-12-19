package momo.api.ports.storage

import java.io.ByteArrayInputStream
import java.util.Arrays

import munit.FunSuite

import momo.api.domain.ids.ImageId
import momo.api.testing.TestImages

final class SourceImageObjectStorageSpec extends FunSuite:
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
    val key = SourceImageObjectKey.fromString("images/test.jpg").fold(fail(_), identity)
    val bytes = Arrays.copyOf(TestImages.jpeg(1, 1), SourceImageObjectStorage.MaxUploadBytes + 2)
    val input = new ByteArrayInputStream(bytes)
    val result = SourceImageObject.read(key, input, None)

    assertEquals(result.swap.toOption, Some(SourceImageObjectFailure.IntegrityViolation))
    assertEquals(input.available(), 1, "stop after the first excess byte")

  test("SHA-256 values require canonical lowercase hexadecimal encoding"):
    val valid = "a" * 64

    assertEquals(Sha256Hex.fromString(valid).map(_.value), Right(valid))
    assert(Sha256Hex.fromString("A" * 64).isLeft)
    assert(Sha256Hex.fromString("a" * 63).isLeft)
