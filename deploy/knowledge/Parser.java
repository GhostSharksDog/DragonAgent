import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.*;
import java.io.*;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import javax.imageio.ImageIO;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.rendering.PDFRenderer;
import org.apache.pdfbox.text.PDFTextStripper;
import org.apache.poi.hwpf.HWPFDocument;
import org.apache.poi.hwpf.usermodel.*;
import org.apache.poi.sl.usermodel.Shape;
import org.apache.poi.sl.usermodel.SlideShow;
import org.apache.poi.sl.usermodel.TextParagraph;
import org.apache.poi.sl.usermodel.TextRun;
import org.apache.poi.sl.extractor.SlideShowExtractor;
import org.apache.poi.hslf.usermodel.HSLFSlideShow;
import org.apache.poi.xslf.usermodel.XMLSlideShow;
import org.apache.poi.ss.usermodel.*;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xwpf.usermodel.*;

public final class Parser {
  record Block(String section, String locator, String text) {}
  private static final ObjectMapper JSON = new ObjectMapper();
  private static final int LIMIT = 64 * 1024 * 1024;

  public static void main(String[] args) throws IOException {
    int port = Integer.getInteger("dragon.parser.port", 8080);
    long idleSeconds = Long.getLong("dragon.parser.idleSeconds", 0L);
    String host = System.getProperty("dragon.parser.host", "0.0.0.0");
    var server = HttpServer.create(new InetSocketAddress(host, port), 4);
    var executor = Executors.newSingleThreadExecutor();
    server.setExecutor(executor);
    var activeParses = new AtomicInteger();
    var lastParse = new AtomicLong(System.nanoTime());
    server.createContext("/health", exchange -> respond(exchange, 200, Map.of("ready", true)));
    server.createContext("/parse", exchange -> {
      activeParses.incrementAndGet();
      try {
        if (!exchange.getRequestMethod().equals("POST")) { respond(exchange, 405, Map.of("error", "POST required")); return; }
        var bytes = exchange.getRequestBody().readNBytes(LIMIT + 1);
        if (bytes.length > LIMIT) { respond(exchange, 413, Map.of("error", "Document exceeds 64 MiB")); return; }
        var kind = exchange.getRequestHeaders().getFirst("X-Document-Format");
        var blocks = new ArrayList<Block>();
        try (var input = new ByteArrayInputStream(bytes)) {
          switch (Objects.toString(kind, "")) {
            case "pdf" -> pdf(bytes, blocks);
            case "docx" -> docx(input, blocks);
            case "doc" -> doc(input, blocks);
            case "pptx" -> slides(new XMLSlideShow(input), blocks);
            case "ppt" -> {
              try (var ppt = new HSLFSlideShow(input)) { slides(ppt, blocks); }
            }
            case "xlsx", "xls" -> spreadsheet(input, blocks);
            default -> throw new IOException("Unsupported document format");
          }
        }
        if (blocks.isEmpty()) throw new IOException("Document contains no readable text");
        respond(exchange, 200, blocks);
      } catch (Exception failure) {
        respond(exchange, 422, Map.of("error", Objects.toString(failure.getMessage(), "Document parse failed")));
      } finally {
        lastParse.set(System.nanoTime());
        activeParses.decrementAndGet();
      }
    });
    server.start();
    if (idleSeconds > 0) {
      var idleTimer = Executors.newSingleThreadScheduledExecutor();
      idleTimer.scheduleWithFixedDelay(() -> {
        if (activeParses.get() == 0 && System.nanoTime() - lastParse.get() >= TimeUnit.SECONDS.toNanos(idleSeconds)) {
          server.stop(3);
          executor.shutdown();
          idleTimer.shutdown();
        }
      }, idleSeconds, Math.min(idleSeconds, 5), TimeUnit.SECONDS);
    }
  }

  private static void respond(HttpExchange exchange, int status, Object result) throws IOException {
    var bytes = JSON.writeValueAsBytes(result);
    exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
    exchange.sendResponseHeaders(status, bytes.length);
    try (var output = exchange.getResponseBody()) { output.write(bytes); }
  }

  private static void add(List<Block> blocks, String section, String locator, String text) throws IOException {
    if (text == null || text.isBlank()) return;
    if (blocks.size() >= 50_000) throw new IOException("Document has too many structural elements");
    blocks.add(new Block(section, locator, text.strip()));
  }

  private static void pdf(byte[] bytes, List<Block> blocks) throws Exception {
    try (PDDocument document = Loader.loadPDF(bytes)) {
      if (document.getNumberOfPages() > 1500) throw new IOException("PDF exceeds 1500 pages");
      var stripper = new PDFTextStripper();
      stripper.setSortByPosition(true);
      var renderer = new PDFRenderer(document);
      for (int index = 0; index < document.getNumberOfPages(); index++) {
        int page = index + 1;
        stripper.setStartPage(page); stripper.setEndPage(page);
        String text = stripper.getText(document);
        if (text.strip().length() >= 12) {
          for (String paragraph : text.split("\\R\\s*\\R")) add(blocks, "PDF", "Page " + page, paragraph);
        } else {
          var media = document.getPage(index).getMediaBox();
          float dpi = Math.min(170, 72f * 2200f / Math.max(media.getWidth(), media.getHeight()));
          var file = Files.createTempFile("dragon-ocr-", ".png");
          var output = Files.createTempFile("dragon-ocr-", ".tsv");
          try {
            ImageIO.write(renderer.renderImageWithDPI(index, dpi), "png", file.toFile());
            var ocr = new ProcessBuilder("tesseract",file.toString(),"stdout","-l","chi_sim+eng","-c","tessedit_create_tsv=1")
                .redirectOutput(output.toFile()).redirectError(ProcessBuilder.Redirect.DISCARD).start();
            if (!ocr.waitFor(30, TimeUnit.SECONDS)) { ocr.destroyForcibly(); throw new IOException("OCR timeout on page " + page); }
            if (ocr.exitValue() != 0) throw new IOException("OCR failed on page " + page);
            String prior = "";
            var words = new StringBuilder();
            String position = "";
            for (String line : Files.readAllLines(output)) {
              var fields = line.split("\\t", 12);
              if (fields.length != 12 || !fields[0].equals("5") || fields[11].isBlank()) continue;
              String group = fields[2] + ":" + fields[3] + ":" + fields[4];
              if (!group.equals(prior)) {
                add(blocks, "PDF OCR", "Page " + page + position, words.toString());
                words.setLength(0);
                prior = group;
                position = " OCR x=" + fields[6] + ",y=" + fields[7];
              }
              words.append(fields[11]).append(' ');
            }
            add(blocks, "PDF OCR", "Page " + page + position, words.toString());
          } finally { Files.deleteIfExists(file); Files.deleteIfExists(output); }
        }
      }
    }
  }

  private static void docx(InputStream input, List<Block> blocks) throws Exception {
    try (var word = new XWPFDocument(input)) {
      var headings = new TreeMap<Integer,String>();
      int number = 0;
      for (var element : word.getBodyElements()) {
        number++;
        if (element instanceof XWPFParagraph paragraph) {
          String style = Objects.toString(paragraph.getStyle(), "").toLowerCase(Locale.ROOT).replace(" ", "");
          if ((style.startsWith("heading") || style.startsWith("标题")) && style.matches(".*[1-9]$")) {
            int level = Character.digit(style.charAt(style.length()-1), 10);
            headings.tailMap(level).clear();
            headings.put(level, paragraph.getText());
          }
          add(blocks, String.join(" / ", headings.values()), "Paragraph " + number, paragraph.getText());
        } else if (element instanceof XWPFTable table) {
          int row = 0;
          String header = "";
          for (var tableRow : table.getRows()) {
            var cells = String.join(" | ", tableRow.getTableCells().stream().map(XWPFTableCell::getText).toList());
            if (++row == 1) header = cells;
            add(blocks, String.join(" / ", headings.values()), "Table " + number + ", row " + row, row > 1 ? header + "\n" + cells : cells);
          }
        }
      }
    }
  }

  private static void doc(InputStream input, List<Block> blocks) throws Exception {
    try (var word = new HWPFDocument(input)) {
      var text = word.getRange();
      String section = "";
      for (int i = 0; i < text.numParagraphs(); i++) {
        var paragraph = text.getParagraph(i);
        var style = word.getStyleSheet().getStyleDescription(paragraph.getStyleIndex());
        String name = style == null ? "" : style.getName();
        String contents = paragraph.text().replace("\u0007", " | ");
        if (name != null && (name.startsWith("Heading") || name.startsWith("标题"))) section = contents.strip();
        add(blocks, section, "Paragraph " + (i+1), contents);
      }
    }
  }

  private static <S extends Shape<S,P>, P extends TextParagraph<S,P,? extends TextRun>> void slides(
      SlideShow<S,P> presentation, List<Block> blocks) throws Exception {
    try (presentation; var extractor = new SlideShowExtractor<S,P>(presentation)) {
      int index=0;
      for (var slide : presentation.getSlides()) {
        String location = "Slide " + (++index);
        String section = Objects.toString(slide.getTitle(), location);
        extractor.setSlidesByDefault(true);
        extractor.setNotesByDefault(false);
        add(blocks, section, location, extractor.getText(slide));
        extractor.setSlidesByDefault(false);
        extractor.setNotesByDefault(true);
        add(blocks, section, location + " notes", extractor.getText(slide));
      }
    }
  }

  private static void spreadsheet(InputStream input, List<Block> blocks) throws Exception {
    try (var workbook = WorkbookFactory.create(input)) {
      var formatting = new DataFormatter(Locale.ROOT);
      formatting.setUseCachedValuesForFormulaCells(true);
      for (Sheet sheet : workbook) {
        String header = "";
        for (Row row : sheet) {
          if (row.getLastCellNum() < 1) continue;
          var labels = new ArrayList<String>();
          for (int col = 0; col < Math.min(256,row.getLastCellNum()); col++) {
            String value = formatting.formatCellValue(row.getCell(col));
            if (!value.isBlank()) labels.add(org.apache.poi.ss.util.CellReference.convertNumToColString(col) + "=" + value);
          }
          if (labels.isEmpty()) continue;
          String values = String.join(" | ", labels);
          var location = new CellRangeAddress(row.getRowNum(),row.getRowNum(),0,Math.min(255,row.getLastCellNum()-1));
          if (header.isEmpty()) header = values;
          add(blocks, sheet.getSheetName(), sheet.getSheetName() + "!" + location.formatAsString(),
              values.equals(header) ? values : header + "\n" + values);
        }
      }
    }
  }
}
